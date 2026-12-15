# Flight SQL requirements (ADR-0010 amendment of 2026-12-15, step 4)

Design only, for a desktop analytics sidecar. Never inside a vt daemon or a health app: a
listening gRPC server is an egress and attack-surface decision those apps do not take (rule 2),
and mobile nodes do not host servers at all.

## Requirements

1. **Opt-in, loopback, off by default.** The server binds `127.0.0.1` only, starts when the
   operator asks, and is a separate program from the node it reads. Nothing in a sync path
   depends on it being up.
2. **Tickets are signed and expiring.** A ticket carries a statement hash, an expiry, and a
   session id, signed by the server's local key. It never carries the raw SQL unsigned (anyone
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
   convention.
6. **Local audit.** Queries served are appended to a local log file: when, statement hash,
   rows served. The log stays on the machine; it is not telemetry and does not travel.

## Open questions

- The executor seam: routing SQL to a Tauri WebView's Quereus (JS) from Rust needs a bridge the
  sketch only names. Serving Parquet scans and snapshot tables from Rust directly may be the
  smaller first cut, with WebView routing later.
- Versions: `arrow-flight` and `tonic` pins must match the Arrow line vt already carries
  (59.3), decided when this step is taken, with the licence check the ADR requires.
