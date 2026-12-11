/**
 * An officer's private drafts (ADR-0007, amendment of 2026-12-11; deviation X9): upstream's unsigned
 * officer writes, kept as records in the peer's own draft box until a person signs them.
 *
 * Two kinds so far, each naming the officer who made it and never signed:
 *
 * - a **revision draft** (`ELECTION_REVISION_PROPOSAL`) of an election proposal: the whole revision
 *   upstream's `adjustElection` writes (type, keyholders, threshold, tags, instructions, timeline).
 *   A newer draft of the same election supersedes the latest one, as upstream replaces its
 *   outstanding proposal; nothing is overwritten.
 * - a **withdrawal draft** (`RETRACTION`) of a ballot proposal: upstream's
 *   `withdrawBallotConfirmation`, which closes the submitter's confirmation task.
 * - a **rejection draft** (`RETRACTION`, its entity naming the officer): upstream's `rejectTask`
 *   on a ballot's confirmation task, which closes that officer's task and signs nothing.
 *
 * Reads take the latest draft by stamp, then id, so they never depend on the order records came in.
 *
 * @module
 */

import { targets, type Rec } from '@cosys/meta';

import { ELECTION_REVISION_PROPOSAL, RETRACTION, key } from '../concepts';
import { record } from '../records';
import type { ElectionProposalBody, Timeline } from './setup';

export interface RevisionDraftBody {
  readonly authority: string;
  readonly election: string;
  /** The revision it would become: one past the current one, which upstream numbers 0. */
  readonly revision: number;
  readonly type: 'o' | 'a';
  readonly keyholders: readonly string[];
  readonly threshold: number;
  readonly tags: readonly string[];
  readonly instructions: string;
  readonly timeline: Timeline;
}

export interface WithdrawalBody {
  readonly election: string;
  readonly ballot: string;
}

const later = (a: Rec, b: Rec): number =>
  b.stamp - a.stamp || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);

/** The latest revision draft of an election, or undefined. */
export function revisionDraftOf(
  drafts: readonly Rec[],
  election: Rec<ElectionProposalBody>,
): Rec<RevisionDraftBody> | undefined {
  return drafts
    .filter(
      (r): r is Rec<RevisionDraftBody> =>
        r.concept === key(ELECTION_REVISION_PROPOSAL) && targets(r, 'revises')[0] === election.id,
    )
    .sort(later)[0];
}

/** A revision draft of an election, superseding the latest one when there is one. */
export function revisionDraft(
  officer: string,
  election: Rec<ElectionProposalBody>,
  body: RevisionDraftBody,
  latest: Rec<RevisionDraftBody> | undefined,
  at: number,
): Rec<RevisionDraftBody> {
  return record({
    concept: key(ELECTION_REVISION_PROPOSAL),
    author: officer,
    stamp: latest && latest.stamp >= at ? latest.stamp + 1 : at,
    entity: `${election.entity}/revision/${body.revision}`,
    refs: [
      { role: 'revises', target: election.id },
      ...(latest ? [{ role: 'supersedes', target: latest.id }] : []),
    ],
    body,
  });
}

/** The withdrawal draft of a ballot proposal, or undefined. */
export function withdrawalOf(drafts: readonly Rec[], ballot: Rec): Rec<WithdrawalBody> | undefined {
  return drafts.find(
    (r): r is Rec<WithdrawalBody> =>
      r.concept === key(RETRACTION) &&
      targets(r, 'retracts')[0] === ballot.id &&
      r.entity === `${ballot.entity}/withdrawal`,
  );
}

/** The officers whose rejection of their confirmation task of a ballot this peer holds. */
export function rejectionsOf(drafts: readonly Rec[], ballot: Rec): string[] {
  return drafts
    .filter(
      (r) =>
        r.concept === key(RETRACTION) &&
        targets(r, 'retracts')[0] === ballot.id &&
        r.entity === `${ballot.entity}/rejection/${r.author}`,
    )
    .map((r) => r.author);
}

/** An officer's rejection of their own confirmation task (upstream's `rejectTask`, unsigned). */
export function rejectionDraft(
  officer: string,
  ballot: Rec<{ readonly election: string; readonly ballot: string }>,
  at: number,
): Rec<WithdrawalBody> {
  return record({
    concept: key(RETRACTION),
    author: officer,
    stamp: Math.max(at, ballot.stamp),
    entity: `${ballot.entity}/rejection/${officer}`,
    refs: [{ role: 'retracts', target: ballot.id }],
    body: { election: ballot.body.election, ballot: ballot.body.ballot },
  });
}

/** The submitter's withdrawal of a ballot proposal from confirmation. */
export function withdrawalDraft(
  officer: string,
  ballot: Rec<{ readonly election: string; readonly ballot: string }>,
  at: number,
): Rec<WithdrawalBody> {
  return record({
    concept: key(RETRACTION),
    author: officer,
    stamp: Math.max(at, ballot.stamp),
    entity: `${ballot.entity}/withdrawal`,
    refs: [{ role: 'retracts', target: ballot.id }],
    body: { election: ballot.body.election, ballot: ballot.body.ballot },
  });
}
