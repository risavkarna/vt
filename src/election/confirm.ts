/**
 * A ballot's confirmation (plan 2.2, `task-sign`): the `ceb` officers sign a ballot proposal through
 * a signing session, as an administration change is signed at `rad` (`src/governance/admin.ts`).
 * The first signer opens the session (`SIGNING_SESSION`, subject the ballot proposal, scope `ceb`)
 * and each later one cosigns it (`COSIGN`). A submitter who signed at submission, which upstream
 * does only above a `ceb` threshold of 1, counts too. The ballot is confirmed once as many
 * signers as the threshold have signed: a fold over the records, so more signatures never undo it.
 *
 * @module
 */

import { targets, type Rec } from '@cosys/meta';

import { SIGNING_SESSION, key } from '../concepts';
import { cosignRecord, signersOf } from '../governance/admin';
import { record } from '../records';
import type { BallotProposalBody, Seen } from './ballots';
import { rejectionsOf, withdrawalOf } from './drafts';

/** The confirmation sessions of a ballot proposal, oldest first. */
export function ballotSessionsOf(records: readonly Rec[], ballot: Rec): Rec[] {
  return records
    .filter((r) => r.concept === key(SIGNING_SESSION) && targets(r, 'subject')[0] === ballot.id)
    .sort((a, b) => a.stamp - b.stamp || (a.id < b.id ? -1 : 1));
}

/** Who has signed a ballot's confirmation, in what this peer holds. */
export function ballotSigners(records: readonly Rec[], ballot: Rec<BallotProposalBody>): string[] {
  const signers = ballotSessionsOf(records, ballot).flatMap((s) => signersOf(records, s));
  return [...new Set([...(ballot.body.submitterSigned ? [ballot.author] : []), ...signers])];
}

/** What this peer has seen of a ballot's confirmation: shared signatures and its own drafts. */
export function seenOf(
  records: readonly Rec[],
  drafts: readonly Rec[],
  ballot: Rec<BallotProposalBody>,
): Seen {
  return {
    withdrawn: withdrawalOf(drafts, ballot) !== undefined,
    signers: ballotSigners(records, ballot),
    rejected: rejectionsOf(drafts, ballot),
  };
}

/** An officer's signature on a ballot: the session if none is open yet, or a cosign of it. */
export function signBallot(
  records: readonly Rec[],
  ballot: Rec<BallotProposalBody>,
  authority: string,
  admin: number,
  by: string,
  at: number,
): Rec {
  const open = ballotSessionsOf(records, ballot)[0];
  if (open) return cosignRecord(open, by, at);
  return record({
    concept: key(SIGNING_SESSION),
    author: by,
    stamp: Math.max(at, ballot.stamp),
    entity: `${ballot.entity}/signing/ceb`,
    refs: [{ role: 'subject', target: ballot.id }],
    body: { authority, scope: 'ceb', admin },
  });
}
