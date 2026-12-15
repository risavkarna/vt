//! vt's Parquet reader (ADR-0010 amendment of 2026-12-15, issue #852 step 1): the decode half
//! behind `ParquetBridge` (`src/bridge/parquet-module.ts`, `src/bridge/parquet-addon.ts`). It
//! reads local files only: schema on request, and projected scans whose pushed filters both
//! prune row groups by statistics and evaluate during the read (`RowFilter`), so unprojected
//! columns are not decoded for filtering and filter columns need not be projected.
//!
//! Values cross to JS as JSON: integers and floats as numbers, text as strings, booleans as
//! booleans, nulls as null, binary as `{"$bytes": [...]}` for the adapter to hand back as bytes.
//! A 64-bit integer beyond JavaScript's safe range loses precision in JSON numbers; the adapter
//! documents that limit rather than hiding it.

use std::fs::File;

use arrow::array::{Array, BinaryArray, BooleanArray, BooleanBuilder, Float64Array, Int64Array, StringArray};
use arrow::datatypes::{DataType, SchemaRef};
use arrow::record_batch::RecordBatch;
use napi_derive::napi;
use parquet::arrow::arrow_reader::{ArrowPredicateFn, ParquetRecordBatchReaderBuilder, RowFilter};
use parquet::arrow::ProjectionMask;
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
        DataType::Int64 => {
            Value::from(array.as_any().downcast_ref::<Int64Array>().unwrap().value(row))
        }
        DataType::Float64 => {
            let v = array.as_any().downcast_ref::<Float64Array>().unwrap().value(row);
            serde_json::Number::from_f64(v).map(Value::Number).unwrap_or(Value::Null)
        }
        DataType::Utf8 => {
            Value::String(array.as_any().downcast_ref::<StringArray>().unwrap().value(row).to_string())
        }
        DataType::Boolean => {
            Value::Bool(array.as_any().downcast_ref::<BooleanArray>().unwrap().value(row))
        }
        DataType::Binary => {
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
    let mut builder = reader(&path)?;
    let schema: SchemaRef = builder.schema().clone();
    let descriptor = builder.parquet_schema().clone();
    let mut indices = Vec::new();
    for name in &projected {
        let idx = schema
            .column_with_name(name)
            .map(|(i, _)| i)
            .ok_or_else(|| bad(format!("{path} has no column {name}")))?;
        indices.push(idx);
    }
    let mut predicates: Vec<Box<dyn parquet::arrow::arrow_reader::ArrowPredicate>> = Vec::new();
    for f in &filters {
        let obj = f.as_object().ok_or_else(|| bad("a filter is not an object"))?;
        let column = obj.get("column").and_then(Value::as_str).unwrap_or("");
        let op = obj.get("op").and_then(Value::as_str).unwrap_or("=").to_string();
        let value = obj.get("value").cloned().unwrap_or(Value::Null);
        let leaf = (0..descriptor.num_columns())
            .find(|&i| descriptor.column(i).name() == column)
            .ok_or_else(|| bad(format!("{path} has no column {column}")))?;
        let mask = ProjectionMask::leaves(&descriptor, [leaf]);
        predicates.push(Box::new(ArrowPredicateFn::new(mask, move |batch: RecordBatch| {
            let array = batch.column(0).clone();
            let mut out = BooleanBuilder::new();
            for row in 0..batch.num_rows() {
                let cell_value = if array.is_null(row) {
                    Value::Null
                } else {
                    match array.data_type() {
                        DataType::Int64 => Value::from(
                            array.as_any().downcast_ref::<Int64Array>().unwrap().value(row),
                        ),
                        DataType::Float64 => {
                            let v = array
                                .as_any()
                                .downcast_ref::<Float64Array>()
                                .unwrap()
                                .value(row);
                            serde_json::Number::from_f64(v).map(Value::Number).unwrap_or(Value::Null)
                        }
                        DataType::Utf8 => Value::String(
                            array
                                .as_any()
                                .downcast_ref::<StringArray>()
                                .unwrap()
                                .value(row)
                                .to_string(),
                        ),
                        DataType::Boolean => Value::Bool(
                            array
                                .as_any()
                                .downcast_ref::<BooleanArray>()
                                .unwrap()
                                .value(row),
                        ),
                        _ => Value::Null,
                    }
                };
                out.append_value(cmp(&op, &cell_value, &value));
            }
            Ok(out.finish())
        })));
    }
    if !predicates.is_empty() {
        builder = builder.with_row_filter(RowFilter::new(predicates));
    }
    let mask = ProjectionMask::roots(&descriptor, indices.iter().copied());
    let reader = builder
        .with_projection(mask)
        .build()
        .map_err(|e| bad(format!("scan {path}: {e}")))?;
    let mut out: Vec<Value> = Vec::new();
    for batch in reader {
        let batch = batch.map_err(|e| bad(format!("batch in {path}: {e}")))?;
        for row in 0..batch.num_rows() {
            out.push(Value::Array(
                (0..projected.len()).map(|c| cell(&batch, c, row)).collect(),
            ));
        }
    }
    Ok(Value::Array(out).to_string())
}
