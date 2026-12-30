//! vt's views over the log through DataFusion (vt ADR-0010 §2, plan task 7.1). vt projects the
//! records a view reads into flat tables (`src/views/views.ts`), and this addon runs the view's SQL
//! over them and gives the rows back. It holds nothing between calls and reaches no file and no
//! network: the log stays in vt's storage box, and a view is a function of what it is handed.
//!
//! Tables arrive as JSON: `{ "<name>": { "columns": [["<col>", "text" | "int" | "bool"], ...],
//! "rows": [[...], ...] } }`. Rows come back as a JSON array of objects, column by name, with
//! text, 64-bit integers (and unsigned and float aggregates), booleans and nulls.

use std::sync::Arc;

use datafusion::arrow::array::{
    Array, ArrayRef, BooleanArray, BooleanBuilder, Float64Array, Int64Array, Int64Builder,
    StringArray, StringBuilder, StringViewArray, UInt64Array,
};
use datafusion::arrow::datatypes::{DataType, Field, Schema};
use datafusion::arrow::record_batch::RecordBatch;
use datafusion::datasource::MemTable;
use datafusion::execution::context::SQLOptions;
use datafusion::prelude::SessionContext;
use napi::bindgen_prelude::Buffer;
use napi_derive::napi;
use prost::Message;
use serde_json::{Map, Value};

fn bad(why: impl std::fmt::Display) -> napi::Error {
    napi::Error::from_reason(why.to_string())
}

fn column(kind: &str, rows: &[Value], i: usize) -> Result<(DataType, ArrayRef), napi::Error> {
    let cell = |row: &Value| {
        row.as_array()
            .and_then(|r| r.get(i))
            .cloned()
            .unwrap_or(Value::Null)
    };
    match kind {
        "text" => {
            let mut b = StringBuilder::new();
            for row in rows {
                match cell(row) {
                    Value::Null => b.append_null(),
                    Value::String(s) => b.append_value(s),
                    other => return Err(bad(format!("a text cell holds {other}"))),
                }
            }
            Ok((DataType::Utf8, Arc::new(b.finish())))
        }
        "int" => {
            let mut b = Int64Builder::new();
            for row in rows {
                match cell(row) {
                    Value::Null => b.append_null(),
                    Value::Number(n) => b.append_value(
                        n.as_i64()
                            .ok_or_else(|| bad("an int cell is not a 64-bit integer"))?,
                    ),
                    other => return Err(bad(format!("an int cell holds {other}"))),
                }
            }
            Ok((DataType::Int64, Arc::new(b.finish())))
        }
        "bool" => {
            let mut b = BooleanBuilder::new();
            for row in rows {
                match cell(row) {
                    Value::Null => b.append_null(),
                    Value::Bool(v) => b.append_value(v),
                    other => return Err(bad(format!("a bool cell holds {other}"))),
                }
            }
            Ok((DataType::Boolean, Arc::new(b.finish())))
        }
        other => Err(bad(format!("unknown column type {other}"))),
    }
}

fn table(spec: &Value) -> Result<MemTable, napi::Error> {
    let columns = spec
        .get("columns")
        .and_then(Value::as_array)
        .ok_or_else(|| bad("a table has no columns"))?;
    let rows = spec
        .get("rows")
        .and_then(Value::as_array)
        .ok_or_else(|| bad("a table has no rows"))?;
    let mut fields = Vec::new();
    let mut arrays = Vec::new();
    for (i, c) in columns.iter().enumerate() {
        let pair = c
            .as_array()
            .filter(|p| p.len() == 2)
            .ok_or_else(|| bad("a column is [name, type]"))?;
        let name = pair[0]
            .as_str()
            .ok_or_else(|| bad("a column name is text"))?;
        let kind = pair[1]
            .as_str()
            .ok_or_else(|| bad("a column type is text"))?;
        let (dt, array) = column(kind, rows, i)?;
        fields.push(Field::new(name, dt, true));
        arrays.push(array);
    }
    let schema = Arc::new(Schema::new(fields));
    let batch = RecordBatch::try_new(schema.clone(), arrays).map_err(bad)?;
    MemTable::try_new(schema, vec![vec![batch]]).map_err(bad)
}

fn cell(array: &dyn Array, i: usize) -> Result<Value, napi::Error> {
    if array.is_null(i) {
        return Ok(Value::Null);
    }
    let any = array.as_any();
    if let Some(a) = any.downcast_ref::<StringArray>() {
        return Ok(Value::String(a.value(i).to_string()));
    }
    if let Some(a) = any.downcast_ref::<StringViewArray>() {
        return Ok(Value::String(a.value(i).to_string()));
    }
    if let Some(a) = any.downcast_ref::<Int64Array>() {
        return Ok(Value::from(a.value(i)));
    }
    if let Some(a) = any.downcast_ref::<UInt64Array>() {
        return Ok(Value::from(a.value(i)));
    }
    if let Some(a) = any.downcast_ref::<BooleanArray>() {
        return Ok(Value::Bool(a.value(i)));
    }
    if let Some(a) = any.downcast_ref::<Float64Array>() {
        return Ok(serde_json::Number::from_f64(a.value(i))
            .map(Value::Number)
            .unwrap_or(Value::Null));
    }
    Err(bad(format!(
        "a result column of type {} is not supported",
        array.data_type()
    )))
}

/// Queries only, for SQL and Substrait plans alike: no DDL (an external table would read a file),
/// no DML or COPY (they write), no SET.
fn read_only() -> SQLOptions {
    SQLOptions::new()
        .with_allow_ddl(false)
        .with_allow_dml(false)
        .with_allow_statements(false)
}

/// A fresh context holding the tables in `tables` (JSON, as the module says) and nothing else.
fn context(tables: &str) -> napi::Result<SessionContext> {
    let parsed: Value = serde_json::from_str(tables).map_err(bad)?;
    let specs = parsed
        .as_object()
        .ok_or_else(|| bad("tables are an object by name"))?;
    let ctx = SessionContext::new();
    for (name, spec) in specs {
        ctx.register_table(name.as_str(), Arc::new(table(spec)?))
            .map_err(bad)?;
    }
    Ok(ctx)
}

fn rows_json(batches: &[RecordBatch]) -> napi::Result<String> {
    let mut out = Vec::new();
    for batch in batches {
        let schema = batch.schema();
        for i in 0..batch.num_rows() {
            let mut row = Map::new();
            for (f, col) in schema.fields().iter().zip(batch.columns()) {
                row.insert(f.name().clone(), cell(col.as_ref(), i)?);
            }
            out.push(Value::Object(row));
        }
    }
    serde_json::to_string(&out).map_err(bad)
}

/// Runs `sql` over the tables in `tables` (JSON, as the module says) and answers the rows as JSON.
#[napi]
pub async fn query(tables: String, sql: String) -> napi::Result<String> {
    let ctx = context(&tables)?;
    let batches = ctx
        .sql_with_options(&sql, read_only())
        .await
        .map_err(bad)?
        .collect()
        .await
        .map_err(bad)?;
    rows_json(&batches)
}

/// Runs a Substrait plan (protobuf bytes) over the same tables and answers the rows as JSON, the
/// same rows as the SQL it was produced from. The consumer resolves each read by table name among
/// the tables handed in and opens no file; a plan that would define, write or set anything is
/// refused before it runs, as SQL is.
#[napi]
pub async fn query_substrait(tables: String, plan: Buffer) -> napi::Result<String> {
    let ctx = context(&tables)?;
    let plan = datafusion_substrait::serializer::deserialize_bytes(&plan).map_err(bad)?;
    let logical =
        datafusion_substrait::logical_plan::consumer::from_substrait_plan(&ctx.state(), &plan)
            .await
            .map_err(bad)?;
    read_only().verify_plan(&logical).map_err(bad)?;
    let batches = datafusion::dataframe::DataFrame::new(ctx.state(), logical)
        .collect()
        .await
        .map_err(bad)?;
    rows_json(&batches)
}

/// Produces Substrait plan bytes for `sql` over the same tables. The SQL is planned under the same
/// read-only rule first, so nothing it names is defined or run while the plan is made.
#[napi]
pub async fn sql_to_substrait(tables: String, sql: String) -> napi::Result<Buffer> {
    let ctx = context(&tables)?;
    let logical = ctx
        .sql_with_options(&sql, read_only())
        .await
        .map_err(bad)?
        .into_optimized_plan()
        .map_err(bad)?;
    let plan = datafusion_substrait::logical_plan::producer::to_substrait_plan(&logical, &ctx.state())
        .map_err(bad)?;
    Ok(Buffer::from(plan.encode_to_vec()))
}
