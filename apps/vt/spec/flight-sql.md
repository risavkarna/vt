# Flight SQL requirements (ADR-0010 amendment of 2026-12-15, step 4)

First slice implemented (`vt flight serve`, `native/flight-core`): loopback bind, HMAC-signed
expiring tickets, streaming DoGet, a read-only executor (requirement 5, enforced 2026-12-26), and
Rust tests for the round trip and the refused writes. The metadata commands beyond
statement queries are still stubs, and the audit log (requirement 6) is not written yet.

Never inside a vt daemon or a health app: a listening gRPC server is an egress and
attack-surface decision those apps do not take (rule 2), and mobile nodes do not host servers
at all. The sidecar is a command of the vt CLI itself (`vt flight serve`), not a separate Tauri
app (decided 2026-12-15): one binary, the operator's token file stays a CLI file, and the
server core is a Rust crate behind a thin napi door.

## Requirements

1. **Opt-in, loopback, off by default.** The server binds `127.0.0.1` only, starts when the
   operator runs `vt flight serve`, and is a command of the vt CLI itself rather than a
   separate app. Nothing in a sync path depends on it being up. It serves DataFusion over the
   Parquet snapshot tables in `--dir`, which are projections of `@cosys/macer` records under
   electoral concepts; daemon verbs are unchanged.
2. **Tickets are signed and expiring.** A ticket carries a statement hash, an expiry, and a
   session id, signed by the server's local key. Since 2026-12-26 a statement is SQL text or a Substrait plan
   (`CommandStatementSubstraitPlan`, ADR-0010 amendment of 2026-12-26), and the ticket says which. It never carries the raw SQL unsigned (anyone
   who can reach the port could alter or replay it), and the handshake never returns the auth
   token to the client. Authentication is a local token file (0600, beside the server), checked
   with a constant-time compare.
3. **Streaming executor.** FlightInfo is answered from the planner (schema and estimate)
   without executing the query; DoGet streams batches from one execution with cancellation and
   a statement timeout and row cap. Materialising every batch twice, as the issue sketch does,
   is refused by design.
4. **Metadata commands are implemented or the limitation is documented to clients.** DuckDB,
   ADBC drivers and DBeaver probe catalog and schema metadata on connect; stubs that return
   `unimplemented` break drivers in ways that look like server failure. Implement the small
   set (SQL info, catalogs, schemas, tables) over the same executor, or ship the sidecar
   documented as raw-Flight-only.
5. **The executor is read-only.** The SQL it runs may query snapshot tables (step 1) and
   Parquet-backed tables (step 2); writes through Flight are refused at the executor, not by
   convention. Every statement is planned with DDL, DML (COPY included) and session
   statements disallowed, so it is refused before anything runs; until 2026-12-26 the executor
   planned with DataFusion's defaults and `CREATE TABLE ... AS` went through. A Substrait plan is
   checked with the same options after it is read, and reads only the snapshot tables by name.
   Tested by `the_executor_refuses_writes` and `substrait_plans_read_only_the_snapshot_tables`.
6. **Local audit.** Queries served are appended to a local log file: when, statement hash,
   rows served. The log stays on the machine; it is not telemetry and does not travel.

## Open questions

- The executor seam is settled for the first slice: DataFusion in Rust over the snapshot
  directory (`native/flight-core`), not SQL routed into a WebView. Routing to a live Quereus
  database in the CLI process remains a later option if snapshot-only serving stops being
  enough.
- Versions: `arrow-flight` and `tonic` pins must match the Arrow line vt already carries
  (59.3), decided when this step is taken, with the licence check the ADR requires.
