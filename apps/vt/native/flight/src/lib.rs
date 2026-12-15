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
//!
//! The server itself lives in `vt-flight-core` (plain library, where its round-trip test links
//! without Node symbols); this crate is only the napi door the vt CLI loads.

use napi_derive::napi;

fn bad(why: impl std::fmt::Display) -> napi::Error {
    napi::Error::from_reason(why.to_string())
}

/// Starts the sidecar over `dir` on `port` (0 = OS-assigned) with the hex token from the CLI's
/// `--token-file`, and resolves to the ready line the CLI prints. The server keeps running on
/// the runtime after this returns; the CLI then parks until killed.
#[napi]
pub async fn flight_serve(dir: String, port: u16, token_hex: String) -> Result<String, napi::Error> {
    let (addr, _handle) = vt_flight_core::serve_on(dir, port, token_hex)
        .await
        .map_err(bad)?;
    Ok(format!("VT-FLIGHT-READY port={}", addr.port()))
}
