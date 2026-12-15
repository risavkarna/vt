//! vt's Parquet reader (ADR-0010 amendment of 2026-12-15, issue #852 step 1): the decode half
//! behind `ParquetBridge` (`src/bridge/parquet-module.ts`, `src/bridge/parquet-addon.ts`). It
//! reads local files only: schema on request, and projected scans with pushed filters evaluated
//! here over the decoded batches. Row-group pruning is not done; the projection is real (only
//! named columns are decoded), the predicate is applied row by row after decode.
//!
//! Values cross to JS as JSON: integers and floats as numbers, text as strings, booleans as
//! booleans, nulls as null, binary as `{"$bytes": [...]}` for the adapter to hand back as bytes.
//! A 64-bit integer beyond JavaScript's safe range loses precision in JSON numbers; the adapter
//! documents that limit rather than hiding it.

use std::fs::File;

use arrow::array::{Array, BinaryArray, BooleanArray, Float64Array, Int64Array, StringArray};
use arrow::datatypes::SchemaRef;
use arrow::record_batch::RecordBatch;
use napi_derive::napi;
use parquet::arrow::arrow_reader::ParquetRecordBatchReaderBuilder;
use serde_json::Value;

fn bad(why: impl std::fmt::Display) -> napi::Error {
    napi::Error::from_reason(why.to_string())
}

fn reader(path: &str) -> Result<ParquetRecordBatchReaderBuilder<File>, napi::Error> {
    let file = File::open(path).map_err(|e| bad(format!("open {path}: {e}")))?;
    ParquetRecordBatchReaderBuilder::try_new(file)
        .map_err(|e| bad(format!("read {path} as parquet: {e}")))
}

#[napi]
pub fn parquet_schema(path: String) -> Result<String, napi::Error> {
    let builder = reader(&path)?;
    let meta = builder.metadata().file_metadata().clone();
    let columns: Vec<Value> = builder
        .schema()
        .fields()
        .iter()
        .map(|f| {
            serde_json::json!({
                "name": f.name(),
                "type": format!("{:?}", f.data_type()),
            })
        })
        .collect();
    Ok(serde_json::json!({
        "columns": columns,
        "rowCount": meta.num_rows() as i64,
    })
    .to_string())
}

fn cell(batch: &RecordBatch, col: usize, row: usize) -> Value {
    let array = batch.column(col);
    if array.is_null(row) {
        return Value::Null;
    }
    match array.data_type() {
        arrow::datatypes::DataType::Int64 => {
            Value::from(array.as_any().downcast_ref::<Int64Array>().unwrap().value(row))
        }
        arrow::datatypes::DataType::Float64 => {
            let v = array.as_any().downcast_ref::<Float64Array>().unwrap().value(row);
            serde_json::Number::from_f64(v).map(Value::Number).unwrap_or(Value::Null)
        }
        arrow::datatypes::DataType::Utf8 => {
            Value::String(array.as_any().downcast_ref::<StringArray>().unwrap().value(row).to_string())
        }
        arrow::datatypes::DataType::Boolean => {
            Value::Bool(array.as_any().downcast_ref::<BooleanArray>().unwrap().value(row))
        }
        arrow::datatypes::DataType::Binary => {
            let bytes = array.as_any().downcast_ref::<BinaryArray>().unwrap().value(row);
            serde_json::json!({ "$bytes": bytes.iter().map(|b| *b as u64).collect::<Vec<u64>>() })
        }
        other => Value::String(format!("<unsupported {other}>")),
    }
}

fn cmp(op: &str, left: &Value, right: &Value) -> bool {
    match (left, right) {
        (Value::Number(a), Value::Number(b)) => {
            let (x, y) = (a.as_f64().unwrap_or(0.0), b.as_f64().unwrap_or(0.0));
            match op {
                "=" => x == y,
                ">" => x > y,
                ">=" => x >= y,
                "<" => x < y,
                "<=" => x <= y,
                _ => false,
            }
        }
        (Value::String(a), Value::String(b)) => match op {
            "=" => a == b,
            ">" => a > b,
            ">=" => a >= b,
            "<" => a < b,
            "<=" => a <= b,
            _ => false,
        },
        (Value::Bool(a), Value::Bool(b)) => op == "=" && a == b,
        _ => op == "=" && left == right,
    }
}

#[napi]
pub fn parquet_scan(path: String, projected: Vec<String>, filters_json: String) -> Result<String, napi::Error> {
    let filters: Vec<Value> = serde_json::from_str(&filters_json)
        .map_err(|e| bad(format!("filters are not JSON: {e}")))?;
    let builder = reader(&path)?;
    let schema: SchemaRef = builder.schema().clone();
    let mut indices = Vec::new();
    for name in &projected {
        let idx = schema
            .column_with_name(name)
            .map(|(i, _)| i)
            .ok_or_else(|| bad(format!("{path} has no column {name}")))?;
        indices.push(idx);
    }
    let mask = parquet::arrow::ProjectionMask::roots(builder.parquet_schema(), indices.iter().copied());
    let reader = builder
        .with_projection(mask)
        .build()
        .map_err(|e| bad(format!("scan {path}: {e}")))?;
    // Batch columns are the projected ones, in projected order; filter columns may not be
    // projected, so filters naming them need the full batch. Decode filters against a second
    // pass is wasteful; instead the caller projects filter columns by including them, and the
    // adapter strips them again. Here we require every filter column to be projected.
    let mut out: Vec<Value> = Vec::new();
    for batch in reader {
        let batch = batch.map_err(|e| bad(format!("batch in {path}: {e}")))?;
        let at = |name: &str| -> Result<usize, napi::Error> {
            projected
                .iter()
                .position(|c| c == name)
                .ok_or_else(|| bad(format!("filter column {name} is not projected")))
        };
        let checks: Vec<(usize, String, Value)> = filters
            .iter()
            .map(|f| {
                let obj = f.as_object().ok_or_else(|| bad("a filter is not an object"))?;
                let column = obj.get("column").and_then(Value::as_str).unwrap_or("");
                let op = obj.get("op").and_then(Value::as_str).unwrap_or("");
                let value = obj.get("value").cloned().unwrap_or(Value::Null);
                Ok((at(column)?, op.to_string(), value))
            })
            .collect::<Result<Vec<_>, napi::Error>>()?;
        for row in 0..batch.num_rows() {
            if checks.iter().all(|(col, op, v)| cmp(op, &cell(&batch, *col, row), v)) {
                out.push(Value::Array(
                    (0..projected.len()).map(|c| cell(&batch, c, row)).collect(),
                ));
            }
        }
    }
    Ok(Value::Array(out).to_string())
}
