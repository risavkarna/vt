# ADR-0003: Witnessed time: timestamp authorities wherever the spec asks

**Status:** Proposed, 2026-12-10. From Risav's review comment ("original specs also called for
appropriate use of time stamp authorities where needed").

## Context

`doc/election.md` asks for TSA stamps in five places: revisions before the cut-off, key share release,
signed tree nodes, anomaly records (an early key disclosure proved early), and, by vt's vote
design, the edit window and polls close. The schema records `TimestampAuthorities` and
`NumberRequiredTSAs` on the network and the election, with "TODO: constraint" beside them. No check
reads them. Every deadline today is read from the writer's own `context.now`.

## Decision

1. A deadline is a **witness seal**: at least `NumberRequiredTSAs` stamps from TSAs that the
   immutable election record declares. The writer's clock never closes a window or proves a time.
2. The witnessed time of a seal is the need-th earliest stamp from distinct declared TSAs, so no
   single TSA can move it earlier.
3. The `TimestampAuthorities` constraint is written: a valid array of `{ url }`, and
   `NumberRequiredTSAs` at least 1 for an election that has deadlines.
4. Every replica checks the stamps (ADR-0002), not only the writer.

## Laws

E4, H5, T6. Tested with two TSA personas, one late and one silent.

## Open

Which TSA protocol: RFC 3161 responses, or signed stamps from TSAs that are election parties. The
vt starts with a test double behind one interface and leaves the choice to Risav.

## Settled 2026-12-11: both kinds, behind one witness box

Risav, 2026-12-11, on the coordinator's recommendation: an election may declare either kind of TSA,
and both sit behind one witness box (`WitnessBox` in `src/time/tsa.ts`). A declared TSA names its
kind and its key: a party TSA's Ed25519 public key, or the SHA-256 of an RFC 3161 TSA's pinned
certificate. A party stamp is checked as before; an RFC 3161 token goes to a verifier that checks
the message imprint against the digest and the signature against the pinned certificate, and gives
`genTime`. Either way the box yields one attestation `{ by, at }`, so seals and laws never see which
kind spoke. This also fits nep, whose stamps are party-signed.

vt has no RFC 3161 verifier yet. Parsing a time-stamp token needs DER, CMS and X.509 code, which
is either a new dependency (an ADR under tda ADR-01 §7) or a hand-written parser tested against
tokens made by `openssl ts`; that choice is open. Until it is made, the box refuses every RFC 3161
stamp with the reason "no RFC 3161 verifier is configured" rather than accepting one unchecked.
Rejected: accepting an RFC 3161 token on its claimed `genTime` without verifying it, which would
let the writer's clock back in.

## Settled 2026-12-11: the RFC 3161 verifier is our own

Risav, 2026-12-11, on the coordinator's recommendation: vt reads time-stamp tokens with its own
parser, `src/time/rfc3161.ts`, and takes no dependency. It reads DER with definite lengths only, a
CMS `SignedData` whose content is a `TSTInfo` (or a granted `TimeStampResp` around one), and checks:
the imprint is SHA-256 and equals the digest; the token carries the certificate whose SHA-256 the
election pins, that certificate is the signer's and its validity covers `genTime`; the signed
attributes name `TSTInfo` and carry the content's digest; and the signature over them verifies under
the certificate's key (RSA PKCS #1 v1.5 or ECDSA, SHA-256/384/512, through `node:crypto`). It
answers `genTime` or nothing. Its tests use tokens `openssl ts` made (`test/time/rfc3161/make.sh`),
which openssl's own `ts -verify` passed first, and make fresh ones when openssl is on the path. Law
H8 says what it keeps.

Not checked, on purpose: certificate chains and revocation. An election pins the TSA's own
certificate, so trust comes from the election record, not from a CA. The ESS signing-certificate
attribute is not read either: the pin and the signer match already tie the signature to the pinned
certificate. Rejected: a library (a dependency under tda ADR-01 §7 for a few hundred lines of
parsing), and `openssl ts -verify` as a subprocess (a host tool at run time).

## Amendment, 2026-12-12: the officer's witness box on the daemons

Risav chose this on 12 Dec 2026. Upstream opens key release at the timeline's `releasingKeys` by the
releaser's clock. On vt's daemons the officer's peer holds a party-signed TSA: its own Ed25519 key in
the peer's `secrets/`. `create-election` declares it with the proposal in an `election_witness`
record (election, TSA name, key). The peer stamps `polls_closed` once its clock passes the
election's casting close, and the daemons replicate the stamp. A keyholder releases only after the
stamp is in its log (law F6). This is the TSA double that X3 names. An RFC 3161 TSA goes behind the
same witness box later, declared the same way.

Rejected: a separate TSA daemon in the harness (more machinery before release could be compared), and
releasing at the signed timeline with no witness (that would narrow X3 to elections that declare
TSAs, letting the writer's clock decide again).
