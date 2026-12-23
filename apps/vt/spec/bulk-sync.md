# Bulk sync protocol requirements (ADR-0010 amendment of 2026-12-15, step 3)

Design only. No bulk-sync code lands until the compaction manifest (step 2) has a home in a
persistent bridge store (plan 7.3) and strand finality is defined there. The bridge store's
backend is SQLite (per-peer file, decided 2026-12-15), so bulk sync applies into that same
SQLite-backed box through the storage door; there is no second store for synced blocks. The
issue #852 sketch streams Arrow IPC batches over `/optimystic/bulk-sync/1.0.0` with a
length-prefixed JSON request. The shape is usable; the trust rules around it are the work.

## Requirements

1. **Bind the handshake to a strand.** The request names the strand id, the schema fingerprint
   (the manifest design's `schema` field), and the height and hash the requester already holds
   (`fromHeight`, `prevHash`). A responder whose genesis or schema fingerprint differs refuses
   before sending a row. Protocol version is in the protocol id and the request; unknown
   versions refuse.
2. **Verify before ingest, per batch.** Batches land in Arrow IPC streams of the block schema
   (the manifest design's column set, once 7.3 confirms the real Optimystic block shape). Each
   batch is verified whole before any row is applied: block CIDs chain (each block's `prev_cid`
   is the previous block's `block_cid`, starting from the request's `prevHash`), heights are
   contiguous, and the batch is either fully applied or not at all. A stream that ingests first
   and verifies later lets a peer rewrite history by sending it.
3. **Authenticate the responder.** The responder signs the sync offer (strand, genesis,
   fingerprint, range) with a key the requester already trusts for that strand. Anonymous bulk
   sync is a download from a stranger and is refused. Authorization to serve historical blocks
   is the strand's policy, not the protocol's guess.
4. **Bound the work.** Windowed credits, a maximum batch and stream size, and a deadline, all
   enforced on the receiving side while decoding, streaming rather than materialising the whole
   transfer. A responder that ignores credits is disconnected, and rows already verified stay.
5. **Resume by height and hash.** A dropped stream resumes from the last verified height and
   hash. A `prevHash` mismatch stops the sync and reports it; bulk sync never rewrites what is
   held to make the stream fit.
6. **Compaction manifests ride along.** When the responder's range is covered by an anchored
   manifest, the manifest (signed, hash-chained) is offered with the stream, and the requester
   verifies it before accepting snapshot rows in place of blocks. Snapshot rows are only ever
   accepted under a verified manifest.

## Open questions

- Finality and the rollback horizon (plan 7.3). Bulk sync must not be able to move a requester
  across a reorganisation depth nobody has defined.
- CID encoding and the block schema's exact columns, read from Optimystic 1.32 as pinned, not
  from the sketch.
- Whether protocol registration belongs to Optimystic's own registry (likely) rather than to vt,
  whose courier speaks `/cosys-vt/courier/1` and delegates replication to its storage box.
