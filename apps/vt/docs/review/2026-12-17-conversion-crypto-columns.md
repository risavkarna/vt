# The conversion past the network family: upstream's crypto columns (17 December 2026)

*Why this exists: laws A2, G1, G3 and G4 leave the ratchet only when the conversion covers every
upstream table a read verb shows. It covers 7 of 80 tables, the network family. The next family
(users and invitations) cannot be converted the same way, and the choice of how is a decision about
what vt's records hold, so it is written here before any code.*

## What stops the next slice

The network family's tables hold plain data, and vt's records carry every column, so the conversion
is a column map and its back-map gives each row again (A2).

The user and invitation tables also hold upstream's own cryptography, which vt replaces:

| Table | Columns vt has no field for | What vt does instead |
| --- | --- | --- |
| `InviteSlot` | `Cid`, `InviteSignature`, `SigningNonce`, `ResendSalt` | the record's content id and its Ed25519 signature; the admin scope is the signing session it cites |
| `InviteResult` | `Digest`, `InviteSignature`, `InvokedId` | the answer record signed with the invitation key; the user it names |
| `UserKey` | (secp256k1 `PubKey`) | Ed25519 keys (deviation X10) |
| `UserEncryptionKey` | `RegisteredAt`, `SignerKey`, `Signature` | the record's stamp, author and signature |

A2 needs every column back from the converted record. G3 then needs vt's views to read converted
records as they read vt's own, which means vt's door must admit them.

Three tables more need a different shape of conversion: `Ballot`, `Question` and `Option` (and their
proposed forms) are one `ballot` record in vt. That is many rows to one record, which the column map
does not express; it is a fold on the way there and an unfold on the way back.

## Options

1. **Widen vt's bodies.** Each record gains optional fields for upstream's columns (`upstream:
   { cid, inviteSignature, ... }`), which vt's validators accept and ignore. A2 holds by the column
   map. Cost: vt's records carry data vt never checks, and a record written by vt and one converted
   from upstream differ in shape for the same fact.
2. **Carry the columns beside the body.** The conversion returns the record and a sidecar of
   upstream's crypto columns, keyed by record id; the back-map reads both. vt's records keep their
   shape and its door is unchanged; A2 is stated over the pair. Cost: `@cosys/meta`'s conversion type
   holds one body per record, so it grows a sidecar, or the laws are stated in vt's tests over the pair.
3. **Convert modulo the crypto columns.** The columns X10 and ADR-0009 already exempt from the
   differential are exempt from A2 too: the back-map gives the row with those columns replaced by
   placeholders, as the differential compares answers. Cost: A2 becomes "the row again, up to the
   exempt columns", and the exempt list must be the same one the differential reads.

Option 3 is the smallest and matches how the bisimulation already treats these columns; option 2
keeps A2 exact. Either leaves vt's own records and door as they are. The ballot fold is needed under
every option.

## The work, once decided

About eight families: users and invitations, elections and revisions, ballots (the fold), keyholders
and the key ceremony, tasks and their nine extensions, registration and the roster, vote blocks and
the tally, and the device tables. Each needs its column maps, its upstream reads written from the
engines' selects (for G3), and the reads vt's verbs answer from it. G1 and G4 follow from the maps
and the handler pairing once every family is in.
