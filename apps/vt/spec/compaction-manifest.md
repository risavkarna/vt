# The compaction manifest (ADR-0010 amendment of 2026-12-15, step 2)

Design only. No compaction code lands until the questions at the end have answers and plan 7.3 has
a persistent bridge store to compact. A manifest describes one Parquet snapshot of finalized
Optimystic blocks for one strand. It does not replace the blocks: while originals are retained,
the snapshot is a derived read optimisation (the virtual table of step 1), and a view must give
the same answer with or without it.

## Schema

Canonical form first, bytes second: the manifest is a JSON object with keys sorted, hashed over
that canonical form, and signed over the hash. A Parquet file whose bytes change has a different
hash and matches no manifest.

| Field | Meaning |
| --- | --- |
| `v` | Manifest format version, starting at 1. A reader refuses a version it does not know rather than guessing. |
| `strand` | The strand id the snapshot covers. |
| `schema` | The block schema fingerprint: a hash of the column schema (names and types) the snapshot was written with, so a reader can refuse a file whose columns drifted from the manifest's claim. Named, not derived from the file, because the file is what is being verified. |
| `fromHeight`, `toHeight` | Inclusive block height range, `fromHeight <= toHeight`. |
| `rowCount` | Blocks in the range, checked against the file's own row count on read. |
| `fileHash` | Hash of the Parquet file bytes (algorithm named in `hashAlg`). |
| `hashAlg` | Ours is SHA-256, as elsewhere in vt. The issue sketch's BLAKE3 is fine cryptography and a second hash to pin; naming the algorithm in the manifest keeps the door open without opening it now. |
| `prev` | Hash of the previous manifest for this strand, or `null` for the first. Continuity is checkable: no gap, no overlap, no fork silently accepted. |
| `signer`, `signature` | Who compacted, signing the canonical manifest hash with a person or authority key, never an agent alone (law H1's family). |
| `horizon` | The rollback horizon the compactor believed in when it ran: blocks at or below `toHeight` were final and past reorganisation depth. Recorded so a later reader can see the claim was made, not assumed. |
| `createdAt` | Wall-clock at compaction, bookkeeping only. No correctness rule reads it (H5's lesson). |

## Signing and anchoring

The signed manifest is anchored as a record in the strand's store, in pen (a new record, never an
edit), citing the file hash. Peers that hold the manifest record can verify a snapshot they did
not make. The Parquet file itself is not a record and lives outside the store, like an export
file: reachable by the URI the manifest's keeper is configured with, never fetched from a host
rule 2 does not list.

## When blocks may leave the hot store

Compaction alone deletes nothing. Originals may be dropped from the hot store only when all of
these hold, and the check is a test, not a hope:

1. The manifest for their range is anchored, signature valid, `prev` chain continuous to genesis.
2. The file hash verifies against the anchored manifest, and its rows match `rowCount` and the
   schema fingerprint.
3. Every block in the range is past the rollback horizon (7.3 must say what finality means for
   the strand; until it does, this step has no code at all).
4. The snapshot answers the views the originals answered, by the storage conformance suite run
   against both.

## Open questions this design does not answer

- **Finality.** What makes a block final in a Sereus strand, and how deep is the rollback horizon
  in practice? This is 7.3's question, and compaction waits on it.
- **Retention.** After step 4 above, who keeps the originals, for how long, and under whose key?
  Medical-adjacent records may have retention duties a strand snapshot does not discharge.
- **Row shape.** Blocks are not uniform rows. The block schema in the issue sketch (`strand_id`,
  `block_height`, `block_cid`, `prev_cid`, `timestamp_ms`, `author_peer_id`, `payload_cbor`,
  `signatures_cbor`) is a reasonable start, but column types for CIDs (binary or text) and the
  payload/signatures encoding need to match what Optimystic 1.32 actually emits, read from its
  code, not from the sketch.
- **Who compacts.** Any peer, or only the strand's authority? The signer field assumes an answer;
  the conformance rule for accepting a manifest from a stranger does not exist yet.
