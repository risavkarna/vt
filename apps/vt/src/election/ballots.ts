/**
 * An election's ballots before confirmation (plan task 2.2; upstream `vote-cli` `ballot-submit` and
 * `@votetorrent/workflows/authority` `ballot-confirmation.ts`, read at a8b3835).
 *
 * Upstream proposes a ballot and submits it for confirmation under the authority's `ceb` scope.
 * Submitting locks it: from then on it is confirmed or withdrawn, never edited. At a `ceb`
 * threshold above 1 the submitting officer signs as it submits; at a threshold of 1 nobody signs at
 * submit, and the submitter gets a confirmation task instead. vt writes the submitted ballot as one
 * `BALLOT_PROPOSAL` of its election's proposal, which says whether the submitter signed it
 * (`submitterSigned`). Confirmations, as `task-sign` writes them, come in a later slice; until then a
 * ballot is locked, not confirmed, and its submitter's task is open.
 *
 * A ballot is written on or before its election's ballot deadline, which a replica checks.
 *
 * @module
 */

import type { PenLog, Rec } from '@cosys/meta';

import { BALLOT_PROPOSAL, key } from '../concepts';
import { canonicalJson, record } from '../records';
import { choiceBytes } from './keys';
import type { ElectionProposalBody } from './setup';

export const BALLOT_ID = /^[A-Za-z0-9._-]{1,80}$/;
export const MAX_DESCRIPTION = 2000;
export const MAX_QUESTIONS = 32;
export const MIN_OPTIONS = 2;
export const MAX_OPTIONS = 64;

export interface Option {
  readonly code: string;
  readonly title: string;
}

/** Upstream's question: one choice from its options, required. */
export interface Question {
  readonly code: string;
  readonly title: string;
  readonly instructions: string;
  readonly options: readonly Option[];
  readonly sequence: number;
}

export interface BallotProposalBody {
  readonly election: string;
  /** Upstream's ballot id: given, or `ballot-<election>-<now>`. */
  readonly ballot: string;
  readonly description: string;
  readonly districts: readonly string[];
  readonly questions: readonly Question[];
  /** Whether the submitter signed at submit, as upstream does above a `ceb` threshold of 1. */
  readonly submitterSigned: boolean;
}

const text = (x: unknown): x is string => typeof x === 'string' && x.length > 0;

/** Why a ballot's body is malformed, or `null`. */
export function ballotRefusal(b: BallotProposalBody): string | null {
  if (!text(b.election)) return 'it names its election';
  if (typeof b.ballot !== 'string' || !BALLOT_ID.test(b.ballot)) return 'its id';
  if (typeof b.description !== 'string' || b.description.length > MAX_DESCRIPTION)
    return `its description is at most ${MAX_DESCRIPTION} characters`;
  if (!Array.isArray(b.districts) || !b.districts.every(text)) return 'its districts are named';
  if (typeof b.submitterSigned !== 'boolean') return 'it says whether its submitter signed';
  const qs = b.questions;
  if (!Array.isArray(qs) || qs.length < 1 || qs.length > MAX_QUESTIONS)
    return `it has 1 to ${MAX_QUESTIONS} questions`;
  for (const [i, q] of qs.entries()) {
    if (!text(q.code) || !text(q.title) || typeof q.instructions !== 'string')
      return 'each question has a code and a title';
    if (q.sequence !== i) return 'its questions are in sequence';
    if (
      !Array.isArray(q.options) ||
      q.options.length < MIN_OPTIONS ||
      q.options.length > MAX_OPTIONS
    )
      return `each question has ${MIN_OPTIONS} to ${MAX_OPTIONS} options`;
    if (!q.options.every((o: Option) => text(o.code) && text(o.title)))
      return 'each option has a code and a title';
  }
  return null;
}

/** The entity of a ballot of an election proposal. */
export const ballotEntity = (proposalEntity: string, ballot: string): string =>
  `${proposalEntity}/ballot/${ballot}`;

/** An officer's submitted ballot, of its election's proposal. */
export function submitBallot(
  officer: string,
  election: Rec<ElectionProposalBody>,
  body: BallotProposalBody,
  at: number,
): Rec<BallotProposalBody> {
  const bad = ballotRefusal(body);
  if (bad) throw new Error(bad);
  return record({
    concept: key(BALLOT_PROPOSAL),
    author: officer,
    stamp: at,
    entity: ballotEntity(election.entity, body.ballot),
    refs: [{ role: 'of', target: election.id }],
    body,
  });
}

/** What one officer's peer has seen of a ballot's confirmation. */
export interface Seen {
  /** Its submitter withdrew it (a draft on the submitter's own peer). */
  readonly withdrawn?: boolean;
  /** The users who signed it: the submitter when it signed at submission, and the session's signers. */
  readonly signers?: readonly string[];
  /** The users whose rejection of their task this peer holds (drafts, so only its own). */
  readonly rejected?: readonly string[];
}

/** Upstream's `readBallotConfirmation` for one ballot, as seen by `me`. */
export function ballotConfirmation(
  ballotRecord: Rec<BallotProposalBody>,
  me: string,
  threshold: number,
  seen: Seen = {},
): {
  readonly locked: boolean;
  readonly confirmed: boolean;
  readonly canWithdraw: boolean;
  readonly ownTaskOpen: boolean;
} {
  const author = ballotRecord.author;
  const signers = new Set(seen.signers ?? (ballotRecord.body.submitterSigned ? [author] : []));
  const rejected = new Set(seen.rejected ?? []);
  const confirmed = signers.size >= threshold;
  // At a threshold of 1 the submitter's own task is the only one; above it, the other officers'.
  const hasTask = (u: string): boolean =>
    (threshold === 1 ? u === author : u !== author) && !signers.has(u) && !rejected.has(u);
  // Withdrawn, or its one task rejected: no confirmation task is open, so it is not locked.
  const closed = seen.withdrawn === true || (threshold === 1 && !hasTask(author));
  if (confirmed || closed)
    return { locked: false, confirmed, canWithdraw: false, ownTaskOpen: false };
  return {
    locked: true,
    confirmed,
    canWithdraw: author === me,
    ownTaskOpen: hasTask(me),
  };
}

/**
 * How many bytes every vote on a ballot is filled to before it is sealed: its longest option on each
 * question, rounded up. A sealed vote's length would otherwise tell which option was chosen.
 */
export function widestVote(all: PenLog, electionId: string, ballotId: string): number {
  const width = (code: string): number => JSON.stringify(JSON.stringify(code)).length;
  const widest = (all.ofConcept(key(BALLOT_PROPOSAL)) as readonly Rec<BallotProposalBody>[])
    .filter((r) => r.body.ballot === ballotId && r.body.election === electionId)
    .map(({ body }) => {
      const answers = body.questions.map((q) => ({
        questionCode: q.code,
        optionCodes: [q.options.map((o) => o.code).reduce((a, b) => (width(b) > width(a) ? b : a))],
      }));
      return choiceBytes(
        electionId,
        ballotId,
        canonicalJson({ ballotId, answers, nonce: '0'.repeat(64) }),
      );
    });
  return Math.ceil(Math.max(1, ...widest) / 64) * 64;
}
