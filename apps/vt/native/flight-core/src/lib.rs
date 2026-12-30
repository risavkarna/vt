//! vt's Flight SQL sidecar (ADR-0010 amendment of 2026-12-15, issue #852 step 4): a loopback
//! Arrow Flight SQL server over DataFusion, registered tables being the Parquet snapshot files
//! in one directory (each file a table named by its stem). It runs inside the vt CLI
//! (`vt flight serve`), not a Tauri app, and never inside a daemon: opt-in, off by default,
//! bound to 127.0.0.1 only.
//!
//! Tickets are HMAC-signed and expiring: the payload (SQL, expiry, session) is signed with the
//! operator's token key before it leaves, and DoGet verifies the signature and expiry before
//! executing anything. The handshake returns no secret. Execution streams batches from one
//! DataFusion execution; FlightInfo answers from the plan schema without running the query.

use std::collections::HashMap;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::Arc;

use arrow::datatypes::SchemaRef;
use arrow_flight::encode::FlightDataEncoderBuilder;
use arrow_flight::flight_descriptor::DescriptorType;
use arrow_flight::flight_service_server::{FlightService, FlightServiceServer};
use arrow_flight::sql::server::{FlightSqlService, PeekableFlightDataStream};
use arrow_flight::sql::{
    ActionBeginSavepointRequest, ActionBeginSavepointResult, ActionBeginTransactionRequest,
    ActionBeginTransactionResult, ActionCancelQueryRequest, ActionCancelQueryResult,
    ActionClosePreparedStatementRequest,
    ActionCreatePreparedStatementRequest, ActionCreatePreparedStatementResult,
    ActionEndSavepointRequest, ActionEndTransactionRequest,
    Any, CommandGetCatalogs, CommandGetDbSchemas,
    CommandGetExportedKeys, CommandGetImportedKeys, CommandGetPrimaryKeys,
    CommandGetSqlInfo, CommandGetTableTypes, CommandGetTables, CommandGetXdbcTypeInfo,
    CommandPreparedStatementQuery, CommandPreparedStatementUpdate, CommandStatementIngest,
    CommandStatementQuery, CommandStatementSubstraitPlan, CommandStatementUpdate, DoPutPreparedStatementResult,
    ProstMessageExt, SqlInfo, TicketStatementQuery,
};
use arrow_flight::{FlightDescriptor, FlightEndpoint, FlightInfo, HandshakeRequest, HandshakeResponse, Ticket};
use datafusion::execution::context::SQLOptions;
use datafusion::prelude::SessionContext;

/// The executor is read-only (spec/flight-sql.md requirement 5): no DDL (a table defined here
/// could read any file the process can), no DML or COPY (they write files), no SET. Refused when
/// the statement is planned, before anything runs.
fn read_only() -> SQLOptions {
    SQLOptions::new()
        .with_allow_ddl(false)
        .with_allow_dml(false)
        .with_allow_statements(false)
}
use futures::{Stream, StreamExt};
use hmac::{Hmac, Mac};
use prost::Message;
use sha2::Sha256;
use tokio_stream::wrappers::TcpListenerStream;
use tonic::transport::Server;
use tonic::{Request, Response, Status, Streaming};

type HmacSha256 = Hmac<Sha256>;

const TICKET_TTL_SECS: u64 = 300;

fn bad(why: impl std::fmt::Display) -> String {
    why.to_string()
}

fn b64url_encode(bytes: &[u8]) -> String {
    const ALPHA: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = String::new();
    for chunk in bytes.chunks(3) {
        let n = chunk.len();
        let b = [chunk[0], *chunk.get(1).unwrap_or(&0), *chunk.get(2).unwrap_or(&0)];
        out.push(ALPHA[(b[0] >> 2) as usize] as char);
        out.push(ALPHA[(((b[0] & 3) << 4) | (b[1] >> 4)) as usize] as char);
        if n > 1 {
            out.push(ALPHA[(((b[1] & 15) << 2) | (b[2] >> 6)) as usize] as char);
        }
        if n > 2 {
            out.push(ALPHA[(b[2] & 63) as usize] as char);
        }
    }
    out
}

fn b64url_decode(text: &str) -> Result<Vec<u8>, String> {
    let val = |c: u8| -> Result<u32, String> {
        match c {
            b'A'..=b'Z' => Ok((c - b'A') as u32),
            b'a'..=b'z' => Ok((c - b'a' + 26) as u32),
            b'0'..=b'9' => Ok((c - b'0' + 52) as u32),
            b'-' => Ok(62),
            b'_' => Ok(63),
            _ => Err("bad base64url".into()),
        }
    };
    let bytes = text.as_bytes();
    let mut out = Vec::new();
    for chunk in bytes.chunks(4) {
        let mut acc: u32 = 0;
        for (i, &c) in chunk.iter().enumerate() {
            acc |= val(c)? << (18 - 6 * i);
        }
        let n = chunk.len();
        out.push((acc >> 16) as u8);
        if n > 2 {
            out.push((acc >> 8) as u8);
        }
        if n > 3 {
            out.push(acc as u8);
        }
    }
    Ok(out)
}

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn hex_bytes(text: &str) -> Result<Vec<u8>, String> {
    if text.len() % 2 != 0 || !text.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(bad("the flight token is not hex"));
    }
    Ok((0..text.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&text[i..i + 2], 16).unwrap())
        .collect())
}

pub struct FlightSql {
    ctx: SessionContext,
    token: Vec<u8>,
    token_hex: String,
    session: String,
}

impl FlightSql {
    fn verify_auth<T>(&self, req: &Request<T>) -> Result<(), Status> {
        let expected = format!("Bearer {}", self.token_hex);
        let given = req
            .metadata()
            .get("authorization")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("");
        // Constant-time enough for a loopback sidecar: compare through HMAC of both sides.
        let mut mac = HmacSha256::new_from_slice(&self.token).expect("hmac key");
        mac.update(given.as_bytes());
        let a = mac.finalize().into_bytes();
        let mut mac = HmacSha256::new_from_slice(&self.token).expect("hmac key");
        mac.update(expected.as_bytes());
        let b = mac.finalize().into_bytes();
        if a == b {
            Ok(())
        } else {
            Err(Status::unauthenticated("invalid or missing Bearer token"))
        }
    }

    fn mint_ticket(&self, sql: &str) -> Vec<u8> {
        self.mint_payload(serde_json::json!({ "k": "sql", "q": sql }))
    }

    fn mint_substrait_ticket(&self, plan: &[u8]) -> Vec<u8> {
        self.mint_payload(serde_json::json!({
            "k": "substrait",
            "p": b64url_encode(plan),
        }))
    }

    fn mint_payload(&self, mut payload: serde_json::Value) -> Vec<u8> {
        payload["exp"] = serde_json::json!(now_secs() + TICKET_TTL_SECS);
        payload["s"] = serde_json::json!(self.session);
        let payload = payload.to_string();
        let payload_b64 = b64url_encode(payload.as_bytes());
        let mut mac = HmacSha256::new_from_slice(&self.token).expect("hmac key");
        mac.update(payload_b64.as_bytes());
        let tag = mac.finalize().into_bytes();
        let tag_hex: String = tag.iter().map(|b| format!("{b:02x}")).collect();
        format!("{payload_b64}.{tag_hex}").into_bytes()
    }

    fn open_ticket(&self, ticket: &[u8]) -> Result<TicketData, Status> {
        let invalid = || Status::invalid_argument("ticket does not verify");
        let text = std::str::from_utf8(ticket).map_err(|_| invalid())?;
        let (payload_b64, tag_hex) = text.split_once('.').ok_or_else(invalid)?;
        let mut mac = HmacSha256::new_from_slice(&self.token).expect("hmac key");
        mac.update(payload_b64.as_bytes());
        let expected: String = mac
            .finalize()
            .into_bytes()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        // Constant-time-ish tag compare through a second MAC over the presented tag.
        let mut m2 = HmacSha256::new_from_slice(&self.token).expect("hmac key");
        m2.update(tag_hex.as_bytes());
        let mut m3 = HmacSha256::new_from_slice(&self.token).expect("hmac key");
        m3.update(expected.as_bytes());
        if m2.finalize().into_bytes() != m3.finalize().into_bytes() {
            return Err(invalid());
        }
        let payload = b64url_decode(payload_b64).map_err(|_| invalid())?;
        let parsed: serde_json::Value =
            serde_json::from_slice(&payload).map_err(|_| invalid())?;
        if parsed.get("s").and_then(|v| v.as_str()) != Some(self.session.as_str()) {
            return Err(invalid());
        }
        let exp = parsed.get("exp").and_then(|v| v.as_u64()).unwrap_or(0);
        if exp < now_secs() {
            return Err(Status::invalid_argument("ticket expired"));
        }
        match parsed.get("k").and_then(|v| v.as_str()) {
            Some("sql") => parsed
                .get("q")
                .and_then(|v| v.as_str())
                .map(|q| TicketData::Sql(q.to_string()))
                .ok_or_else(invalid),
            Some("substrait") => parsed
                .get("p")
                .and_then(|v| v.as_str())
                .and_then(|p| b64url_decode(p).ok())
                .map(TicketData::Substrait)
                .ok_or_else(invalid),
            _ => Err(invalid()),
        }
    }
}

/// What a verified ticket carries: SQL text, or Substrait plan bytes.
enum TicketData {
    Sql(String),
    Substrait(Vec<u8>),
}

/// A Substrait plan as a frame over the snapshot tables, held to the same read-only rule as SQL
/// (requirement 5): the consumer resolves a read by table name among the registered tables and
/// opens no file, and a plan that would define, write or set anything is refused before it runs.
async fn substrait_frame(ctx: &SessionContext, plan_bytes: &[u8]) -> Result<datafusion::dataframe::DataFrame, Status> {
    let plan = datafusion_substrait::serializer::deserialize_bytes(plan_bytes)
        .map_err(|e| Status::invalid_argument(e.to_string()))?;
    let logical = datafusion_substrait::logical_plan::consumer::from_substrait_plan(
        &ctx.state(),
        &plan,
    )
    .await
    .map_err(|e| Status::invalid_argument(e.to_string()))?;
    read_only()
        .verify_plan(&logical)
        .map_err(|e| Status::invalid_argument(e.to_string()))?;
    Ok(datafusion::dataframe::DataFrame::new(ctx.state(), logical))
}

async fn context_over(dir: &str) -> Result<SessionContext, String> {
    let ctx = SessionContext::new();
    let mut tables: Vec<PathBuf> = Vec::new();
    let entries = std::fs::read_dir(dir).map_err(|e| bad(format!("read {dir}: {e}")))?;
    for entry in entries {
        let entry = entry.map_err(|e| bad(e.to_string()))?;
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) == Some("parquet") {
            tables.push(path);
        }
    }
    tables.sort();
    for path in tables {
        let stem = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_string();
        if stem.is_empty() {
            continue;
        }
        ctx.register_parquet(
            stem.as_str(),
            path.to_string_lossy().into_owned(),
            datafusion::prelude::ParquetReadOptions::default(),
        )
        .await
        .map_err(|e| bad(format!("register {}: {e}", path.display())))?;
    }
    Ok(ctx)
}

pub async fn serve_on(
    dir: String,
    port: u16,
    token_hex: String,
) -> Result<(SocketAddr, tokio::task::JoinHandle<Result<(), tonic::transport::Error>>), String> {
    let token = hex_bytes(&token_hex)?;
    if token.len() < 16 {
        return Err(bad("the flight token is too short"));
    }
    let ctx = context_over(&dir).await?;
    let session: String = {
        let mut mac = HmacSha256::new_from_slice(&token).expect("hmac key");
        mac.update(format!("session:{}", now_secs()).as_bytes());
        mac.finalize().into_bytes().iter().map(|b| format!("{b:02x}")).take(16).collect()
    };
    let server = FlightSql { ctx, token, token_hex, session };
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", port))
        .await
        .map_err(|e| bad(format!("bind 127.0.0.1:{port}: {e}")))?;
    let addr = listener.local_addr().map_err(|e| bad(e.to_string()))?;
    let handle = tokio::spawn(async move {
        Server::builder()
            .add_service(FlightServiceServer::new(server))
            .serve_with_incoming(TcpListenerStream::new(listener))
            .await
    });
    Ok((addr, handle))
}

#[tonic::async_trait]
impl FlightSqlService for FlightSql {
    type FlightService = FlightSql;

    async fn do_handshake(
        &self,
        request: Request<Streaming<HandshakeRequest>>,
    ) -> Result<Response<Pin<Box<dyn Stream<Item = Result<HandshakeResponse, Status>> + Send>>>, Status> {
        self.verify_auth(&request)?;
        Ok(Response::new(Box::pin(futures::stream::once(async {
            Ok(HandshakeResponse { protocol_version: 0, payload: Vec::new().into() })
        }))))
    }

    async fn get_flight_info_statement(
        &self,
        command: CommandStatementQuery,
        request: Request<FlightDescriptor>,
    ) -> Result<Response<FlightInfo>, Status> {
        self.verify_auth(&request)?;
        let frame = self
            .ctx
            .sql_with_options(&command.query, read_only())
            .await
            .map_err(|e| Status::invalid_argument(e.to_string()))?;
        let schema: SchemaRef = Arc::new(frame.schema().as_arrow().clone());
        let ticket = Ticket::new(self.mint_ticket(&command.query));
        let ticket_query = TicketStatementQuery { statement_handle: ticket.ticket.clone() };
        let endpoint = FlightEndpoint::new().with_ticket(Ticket::new(ticket_query.as_any().encode_to_vec()));
        let info = FlightInfo::new()
            .try_with_schema(&schema)
            .map_err(|e| Status::internal(e.to_string()))?
            .with_descriptor(FlightDescriptor {
                r#type: DescriptorType::Cmd.into(),
                cmd: Default::default(),
                path: vec![],
            })
            .with_endpoint(endpoint)
            .with_total_records(-1);
        Ok(Response::new(info))
    }

    async fn do_get_statement(
        &self,
        ticket: TicketStatementQuery,
        request: Request<Ticket>,
    ) -> Result<
        Response<Pin<Box<dyn Stream<Item = Result<arrow_flight::FlightData, Status>> + Send>>>,
        Status,
    > {
        self.verify_auth(&request)?;
        let frame = match self.open_ticket(&ticket.statement_handle)? {
            TicketData::Sql(sql) => self
                .ctx
                .sql_with_options(&sql, read_only())
                .await
                .map_err(|e| Status::invalid_argument(e.to_string()))?,
            TicketData::Substrait(plan) => substrait_frame(&self.ctx, &plan).await?,
        };
        let schema: SchemaRef = Arc::new(frame.schema().as_arrow().clone());
        let stream = frame
            .execute_stream()
            .await
            .map_err(|e| Status::internal(e.to_string()))?;
        let mapped = stream.map(|r| r.map_err(|e| arrow_flight::error::FlightError::ExternalError(Box::new(e))));
        let enc = FlightDataEncoderBuilder::new().with_schema(schema).build(mapped);
        let enc = enc.map(|r| r.map_err(|e| Status::internal(e.to_string())));
        Ok(Response::new(Box::pin(enc)))
    }

    async fn get_flight_info_substrait_plan(
        &self,
        command: CommandStatementSubstraitPlan,
        request: Request<FlightDescriptor>,
    ) -> Result<Response<FlightInfo>, Status> {
        self.verify_auth(&request)?;
        let plan_bytes = command
            .plan
            .as_ref()
            .map(|plan| plan.plan.to_vec())
            .ok_or_else(|| Status::invalid_argument("substrait command carries no plan"))?;
        let frame = substrait_frame(&self.ctx, &plan_bytes).await?;
        let schema: SchemaRef = Arc::new(frame.schema().as_arrow().clone());
        let ticket = Ticket::new(self.mint_substrait_ticket(&plan_bytes));
        let ticket_query = TicketStatementQuery { statement_handle: ticket.ticket.clone() };
        let endpoint = FlightEndpoint::new().with_ticket(Ticket::new(ticket_query.as_any().encode_to_vec()));
        let info = FlightInfo::new()
            .try_with_schema(&schema)
            .map_err(|e| Status::internal(e.to_string()))?
            .with_descriptor(FlightDescriptor {
                r#type: DescriptorType::Cmd.into(),
                cmd: Default::default(),
                path: vec![],
            })
            .with_endpoint(endpoint)
            .with_total_records(-1);
        Ok(Response::new(info))
    }

    async fn get_flight_info_sql_info(
        &self,
        _command: CommandGetSqlInfo,
        request: Request<FlightDescriptor>,
    ) -> Result<Response<FlightInfo>, Status> {
        self.verify_auth(&request)?;
        let info = FlightInfo::new()
            .try_with_schema(&arrow::datatypes::Schema::empty().into())
            .map_err(|e| Status::internal(e.to_string()))?
            .with_descriptor(FlightDescriptor {
                r#type: DescriptorType::Cmd.into(),
                cmd: Default::default(),
                path: vec![],
            });
        Ok(Response::new(info))
    }

    async fn register_sql_info(&self, _info: i32, _result: &SqlInfo) {}
}

// The remaining FlightSqlService methods keep the trait's unimplemented defaults; declaring the
// unused request types here keeps the imports honest when a method lands.
#[allow(dead_code)]
fn _unused_types(
    _a: ActionBeginSavepointRequest,
    _b: ActionBeginSavepointResult,
    _c: ActionBeginTransactionRequest,
    _d: ActionBeginTransactionResult,
    _e: ActionCancelQueryRequest,
    _f: ActionCancelQueryResult,
    _g: ActionClosePreparedStatementRequest,
    _h: ActionCreatePreparedStatementRequest,
    _i: ActionCreatePreparedStatementResult,
    _j: ActionEndSavepointRequest,
    _k: ActionEndTransactionRequest,
    _l: CommandGetCatalogs,
    _p: CommandGetDbSchemas,
    _q: CommandGetExportedKeys,
    _r: CommandGetImportedKeys,
    _s: CommandGetPrimaryKeys,
    _t: CommandGetTableTypes,
    _u: CommandGetTables,
    _v: CommandGetXdbcTypeInfo,
    _w: CommandPreparedStatementQuery,
    _x: CommandPreparedStatementUpdate,
    _y: CommandStatementIngest,
    _z: CommandStatementSubstraitPlan,
    _aa: CommandStatementUpdate,
    _ab: DoPutPreparedStatementResult,
    _ac: Any,
    _ad: std::collections::HashMap<String, String>,
) {
    let _ = HashMap::<String, String>::new();
}

#[cfg(test)]
mod tests {
    use super::*;
    use arrow::array::Int64Array;
    use arrow::datatypes::{DataType, Field};
    use arrow::record_batch::RecordBatch;
    use arrow_flight::sql::client::FlightSqlServiceClient;
    use parquet::arrow::ArrowWriter;
    use parquet::file::properties::WriterProperties;
    use std::sync::Arc;
    use datafusion_substrait::substrait::proto as sp;
    use tonic::metadata::MetadataValue;
    use tonic::service::Interceptor;
    use tonic::transport::Channel;

    #[derive(Clone)]
    struct Auth(String);
    impl Interceptor for Auth {
        fn call(&mut self, mut req: Request<()>) -> Result<Request<()>, Status> {
            req.metadata_mut()
                .insert("authorization", MetadataValue::try_from(self.0.as_str()).unwrap());
            Ok(req)
        }
    }

    fn write_fixture(dir: &std::path::Path) {
        let schema = Arc::new(arrow::datatypes::Schema::new(vec![
            Field::new("a", DataType::Int64, false),
            Field::new("b", DataType::Utf8, false),
        ]));
        let batch = RecordBatch::try_new(
            schema.clone(),
            vec![
                Arc::new(Int64Array::from(vec![1, 2, 3])),
                Arc::new(arrow::array::StringArray::from(vec!["a", "b", "c"])),
            ],
        )
        .unwrap();
        let file = std::fs::File::create(dir.join("cold.parquet")).unwrap();
        let props = WriterProperties::builder().build();
        let mut writer = ArrowWriter::try_new(file, schema, Some(props)).unwrap();
        writer.write(&batch).unwrap();
        writer.close().unwrap();
    }

    async fn client(addr: &str, token: &str) -> FlightSqlServiceClient<Channel> {
        let channel = Channel::from_shared(format!("http://{addr}"))
            .unwrap()
            .connect()
            .await
            .unwrap();
        let mut client = FlightSqlServiceClient::new(channel);
        client.set_token(token.to_string());
        client
    }

    /// Asks for FlightInfo on a Substrait plan, as a Flight SQL client sends one.
    async fn substrait_info(addr: &str, token_hex: &str, plan: Vec<u8>) -> Result<FlightInfo, Status> {
        let descriptor = FlightDescriptor::new_cmd(
            CommandStatementSubstraitPlan {
                plan: Some(arrow_flight::sql::SubstraitPlan { plan: plan.into(), version: String::new() }),
                transaction_id: None,
            }
            .as_any()
            .encode_to_vec(),
        );
        let channel = Channel::from_shared(format!("http://{addr}"))
            .unwrap()
            .connect()
            .await
            .unwrap();
        let mut raw = arrow_flight::flight_service_client::FlightServiceClient::with_interceptor(
            channel,
            Auth(format!("Bearer {token_hex}")),
        );
        raw.get_flight_info(Request::new(descriptor)).await.map(|r| r.into_inner())
    }

    /// Every read relation under `rel`, for the plans the tests rewrite.
    fn each_read(rel: &mut sp::Rel, f: &mut impl FnMut(&mut sp::ReadRel)) {
        use sp::rel::RelType;
        match rel.rel_type.as_mut() {
            Some(RelType::Read(read)) => f(read),
            Some(RelType::Project(p)) => p.input.as_deref_mut().into_iter().for_each(|r| each_read(r, f)),
            Some(RelType::Filter(p)) => p.input.as_deref_mut().into_iter().for_each(|r| each_read(r, f)),
            Some(RelType::Fetch(p)) => p.input.as_deref_mut().into_iter().for_each(|r| each_read(r, f)),
            _ => {}
        }
    }

    fn root_input(plan: &mut sp::Plan) -> &mut sp::Rel {
        match plan.relations[0].rel_type.as_mut().unwrap() {
            sp::plan_rel::RelType::Root(root) => root.input.as_mut().unwrap(),
            sp::plan_rel::RelType::Rel(rel) => rel,
        }
    }

    /// A Substrait plan is held to requirement 5 as SQL is: it reads only the snapshot tables, by
    /// name, and a plan that would write is refused. Both hostile plans are rewritten from a real
    /// one, so each fails for the reason named and not for a malformed plan.
    #[tokio::test]
    async fn substrait_plans_read_only_the_snapshot_tables() {
        let dir = std::env::temp_dir().join(format!("vt-flight-substrait-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        write_fixture(&dir);
        let token_hex = "00".repeat(32);
        let (addr, _handle) = serve_on(dir.to_string_lossy().into_owned(), 0, token_hex.clone())
            .await
            .unwrap();
        let addr = addr.to_string();
        let ctx = context_over(&dir.to_string_lossy()).await.unwrap();
        let real = datafusion_substrait::serializer::serialize_bytes("SELECT a, b FROM cold", &ctx)
            .await
            .unwrap();
        assert!(substrait_info(&addr, &token_hex, real.clone()).await.is_ok());

        // A read names a table, never a file: the path of a local-files read is dropped and its
        // last segment looked up among the snapshot tables.
        let local = |uri: &str| {
            let mut plan = *datafusion_substrait::serializer::deserialize_bytes(&real).unwrap();
            each_read(root_input(&mut plan), &mut |read| {
                read.read_type = Some(sp::read_rel::ReadType::LocalFiles(sp::read_rel::LocalFiles {
                    items: vec![sp::read_rel::local_files::FileOrFiles {
                        path_type: Some(sp::read_rel::local_files::file_or_files::PathType::UriFile(
                            uri.to_string(),
                        )),
                        ..Default::default()
                    }],
                    ..Default::default()
                }));
            });
            plan.encode_to_vec()
        };
        let passwd = substrait_info(&addr, &token_hex, local("file:///etc/passwd")).await.unwrap_err();
        assert!(passwd.message().contains("passwd"), "{}", passwd.message());
        assert!(substrait_info(&addr, &token_hex, local("file:///nowhere/cold")).await.is_ok());

        // A plan that inserts into a snapshot table is refused, and the folder is unchanged.
        let mut write = *datafusion_substrait::serializer::deserialize_bytes(&real).unwrap();
        let input = root_input(&mut write).clone();
        *root_input(&mut write) = sp::Rel {
            rel_type: Some(sp::rel::RelType::Write(Box::new(sp::WriteRel {
                op: sp::write_rel::WriteOp::Insert as i32,
                input: Some(Box::new(input)),
                write_type: Some(sp::write_rel::WriteType::NamedTable(sp::NamedObjectWrite {
                    names: vec!["cold".to_string()],
                    ..Default::default()
                })),
                ..Default::default()
            }))),
        };
        // DataFusion 55.2's consumer has no write relation; the read-only check after it would
        // refuse one if a later version adds it.
        let refused = substrait_info(&addr, &token_hex, write.encode_to_vec()).await.unwrap_err();
        assert!(refused.message().contains("Write("), "{}", refused.message());
        assert!(substrait_info(&addr, &token_hex, b"not a plan".to_vec()).await.is_err());
        let files: Vec<_> = std::fs::read_dir(&dir).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert_eq!(files, vec![std::ffi::OsString::from("cold.parquet")]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn flight_sql_round_trip_and_ticket_refusals() {
        let dir = std::env::temp_dir().join(format!("vt-flight-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        write_fixture(&dir);
        let token_hex = "00".repeat(32);
        let (addr, _handle) = serve_on(dir.to_string_lossy().into_owned(), 0, token_hex.clone())
            .await
            .unwrap();
        let addr = addr.to_string();

        // Wrong token: refused.
        let mut bad = client(&addr, "wrong").await;
        assert!(bad.execute("SELECT a FROM cold".to_string(), None).await.is_err());

        // Right token: the statement query streams the filtered rows.
        let mut good = client(&addr, &token_hex).await;
        let info = good
            .execute("SELECT a FROM cold WHERE a > 1".to_string(), None)
            .await
            .unwrap();
        let ticket = info.endpoint.iter().next().unwrap().ticket.clone().unwrap();
        let mut stream = good.do_get(ticket).await.unwrap();
        let mut rows = Vec::new();
        while let Some(item) = stream.next().await {
            let batch = item.unwrap();
            let col = batch.column(0).as_any().downcast_ref::<Int64Array>().unwrap();
            rows.extend((0..col.len()).map(|i| col.value(i)));
        }
        assert_eq!(rows, vec![2, 3]);

        // Forged ticket: refused before anything executes.
        let mut good = client(&addr, &token_hex).await;
        assert!(good.do_get(Ticket::new(b"forged.ticket".to_vec())).await.is_err());

        // Substrait: produce a plan with the crate's producer, fetch its info, redeem the ticket.
        let ctx2 = context_over(&dir.to_string_lossy()).await.unwrap();
        let plan = datafusion_substrait::serializer::serialize_bytes(
            "SELECT a FROM cold WHERE a > 1",
            &ctx2,
        )
        .await
        .unwrap();
        let mut good = client(&addr, &token_hex).await;
        let info = substrait_info(&addr, &token_hex, plan).await.unwrap();
        let ticket = info.endpoint.iter().next().unwrap().ticket.clone().unwrap();
        let mut stream = good.do_get(ticket).await.unwrap();
        let mut rows = Vec::new();
        while let Some(item) = stream.next().await {
            let batch = item.unwrap();
            let col = batch.column(0).as_any().downcast_ref::<Int64Array>().unwrap();
            rows.extend((0..col.len()).map(|i| col.value(i)));
        }
        assert_eq!(rows, vec![2, 3]);

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// spec/flight-sql.md requirement 5: writes are refused at the executor. A statement that
    /// would define a table (and so read any file the process can), write into the snapshot
    /// folder, or change the session is refused when it is planned, and afterwards the folder
    /// and the table are as they were.
    #[tokio::test]
    async fn the_executor_refuses_writes() {
        let dir = std::env::temp_dir().join(format!("vt-flight-ro-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        write_fixture(&dir);
        let token_hex = "00".repeat(32);
        let (addr, _handle) = serve_on(dir.to_string_lossy().into_owned(), 0, token_hex.clone())
            .await
            .unwrap();
        let addr = addr.to_string();
        let mut good = client(&addr, &token_hex).await;
        let out = dir.join("out.csv");
        for sql in [
            "CREATE EXTERNAL TABLE leak STORED AS CSV LOCATION '/etc/passwd'".to_string(),
            "CREATE TABLE copied AS SELECT a FROM cold".to_string(),
            "INSERT INTO cold VALUES (9, 'z')".to_string(),
            "SET datafusion.execution.batch_size = 1".to_string(),
            format!("COPY (SELECT a FROM cold) TO '{}'", out.display()),
        ] {
            assert!(good.execute(sql.clone(), None).await.is_err(), "not refused: {sql}");
        }
        assert!(good.execute("SELECT * FROM leak".to_string(), None).await.is_err());
        let files: Vec<_> = std::fs::read_dir(&dir).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert_eq!(files, vec![std::ffi::OsString::from("cold.parquet")]);
        let info = good.execute("SELECT a FROM cold".to_string(), None).await.unwrap();
        let ticket = info.endpoint.iter().next().unwrap().ticket.clone().unwrap();
        let mut stream = good.do_get(ticket).await.unwrap();
        let mut rows = Vec::new();
        while let Some(item) = stream.next().await {
            let batch = item.unwrap();
            let col = batch.column(0).as_any().downcast_ref::<Int64Array>().unwrap();
            rows.extend((0..col.len()).map(|i| col.value(i)));
        }
        assert_eq!(rows, vec![1, 2, 3]);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
