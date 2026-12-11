/**
 * Setting an election up through the officer daemon (plan task 2.2, first slice; upstream
 * `vote-cli` `create-election` and `elections`, and `@votetorrent/workflows/authority`
 * `election-setup.ts`, read at a8b3835).
 *
 * Upstream writes an election in two parts: the election's fixed details (title, date, type and the
 * deadlines) and its first revision (keyholders, threshold, tags, instructions and the timeline),
 * signed under the authority's `mel` scope. Its ballots come later, each one proposed and confirmed
 * before the ballot deadline. vt writes the same as one `ELECTION_PROPOSAL` record. The proposer's
 * signature counts, and the proposal is current once the `mel` threshold of the authority's officers
 * has signed it, which at a founded network's threshold of 1 is at once. The election core's own
 * record (`ELECTION`, `election.ts`), which also names the ballots, the officers' seal quorum and the
 * TSAs, is written from a current proposal once its ballots are final (a later slice).
 *
 * With the proposal, as upstream's `create-election` does, the officer writes the default
 * registration questions as the election's own (`REGISTRATION_FIELD`, one per question, each of the
 * proposal), signed in the same approval.
 *
 * The CLI's short timeline is upstream's rule: every instant derives from `now` rounded up to a whole
 * second, voting starts `leadMs` later, votes accrue for `windowMs`, and each later event follows a
 * minute after the one before. Registration ends and ballots are final a minute before voting starts.
 *
 * @module
 */

import type { PenLog, Rec } from '@cosys/meta';

import { ADMIN, ELECTION_PROPOSAL, OFFICER, REGISTRATION_FIELD, key } from '../concepts';
import { record } from '../records';

/** Upstream's `ElectionEvent`, in the order its instants run. */
export const EVENTS = [
  'registrationEnds',
  'ballotsFinal',
  'votingStarts',
  'accruingVotes',
  'hashingVotes',
  'releasingKeys',
  'tallyingStarts',
  'validation',
  'certificationStarts',
  'closed',
] as const;
export type ElectionEvent = (typeof EVENTS)[number];
export type Timeline = Readonly<Record<ElectionEvent, number>>;

export const DEFAULT_LEAD_MS = 600_000;
export const DEFAULT_WINDOW_MS = 480_000;
export const MIN_LEAD_MS = 90_000;
export const MIN_WINDOW_MS = 60_000;
export const MAX_LEAD_MS = 30 * 86_400_000;
export const MAX_WINDOW_MS = 7 * 86_400_000;
const STEP_MS = 60_000;
const DIGITS = /^\d{1,12}$/;

export const TITLE = /^[\x20-\x7e]{1,120}$/;
export const MAX_INSTRUCTIONS = 2000;

export interface ElectionProposalBody {
  readonly authority: string;
  /** Upstream's id: `election-` and the instant it was proposed. */
  readonly election: string;
  readonly title: string;
  /** `o` official or `a` ad hoc. */
  readonly type: 'o' | 'a';
  /** The election date: when it closes. */
  readonly date: number;
  readonly revisionDeadline: number;
  readonly ballotDeadline: number;
  readonly keyholders: readonly string[];
  readonly threshold: number;
  readonly tags: readonly string[];
  readonly instructions: string;
  readonly timeline: Timeline;
}

export type TimelineArgs =
  | {
      readonly leadMs: number;
      readonly windowMs: number;
      readonly belowProvenDefaults: boolean;
    }
  | { readonly refused: 'lead-invalid' | 'window-invalid' | 'lead-too-short' | 'window-too-short' };

/** `leadMs` and `windowMs` as the command line hands them, or undefined for the defaults. */
export function timelineArgs(lead: unknown, window: unknown): TimelineArgs {
  const one = (
    v: unknown,
    fallback: number,
    min: number,
    max: number,
    invalid: 'lead-invalid' | 'window-invalid',
    short: 'lead-too-short' | 'window-too-short',
  ): number | { refused: typeof invalid | typeof short } => {
    if (v === undefined) return fallback;
    if (typeof v !== 'string' || !DIGITS.test(v)) return { refused: invalid };
    const ms = Number(v);
    if (ms > max) return { refused: invalid };
    if (ms < min) return { refused: short };
    return ms;
  };
  const leadMs = one(
    lead,
    DEFAULT_LEAD_MS,
    MIN_LEAD_MS,
    MAX_LEAD_MS,
    'lead-invalid',
    'lead-too-short',
  );
  if (typeof leadMs !== 'number') return leadMs;
  const windowMs = one(
    window,
    DEFAULT_WINDOW_MS,
    MIN_WINDOW_MS,
    MAX_WINDOW_MS,
    'window-invalid',
    'window-too-short',
  );
  if (typeof windowMs !== 'number') return windowMs;
  return {
    leadMs,
    windowMs,
    belowProvenDefaults: leadMs < DEFAULT_LEAD_MS || windowMs < DEFAULT_WINDOW_MS,
  };
}

/** The CLI's short timeline from `now`. */
export function cliTimeline(
  now: number,
  leadMs: number,
  windowMs: number,
): { readonly timeline: Timeline; readonly votingStarts: number; readonly date: number } {
  const t = Math.ceil(now / 1000) * 1000;
  const votingStarts = t + leadMs;
  const accruing = votingStarts + windowMs;
  const timeline: Timeline = {
    registrationEnds: votingStarts - STEP_MS,
    ballotsFinal: votingStarts - STEP_MS,
    votingStarts,
    accruingVotes: accruing,
    hashingVotes: accruing + STEP_MS,
    releasingKeys: accruing + 2 * STEP_MS,
    tallyingStarts: accruing + 3 * STEP_MS,
    validation: accruing + 4 * STEP_MS,
    certificationStarts: accruing + 5 * STEP_MS,
    closed: accruing + 6 * STEP_MS,
  };
  return { timeline, votingStarts, date: timeline.closed };
}

/** Upstream's keyholder policy: names unique after trimming and case folding, 2 ≤ threshold ≤ names. */
export function keyholderRefusal(names: readonly string[], threshold: number): string | null {
  const seen = new Set<string>();
  for (const n of names) {
    const k = n.trim().normalize('NFC').toLowerCase();
    if (seen.has(k)) return 'duplicate-keyholder-name';
    seen.add(k);
  }
  if (names.length < 2) return 'too-few-keyholders';
  if (threshold < 2) return 'threshold-too-low';
  if (threshold > names.length) return 'threshold-above-count';
  return null;
}

/** Why a proposal's body is malformed, or `null`. Each check is one a replica makes on arrival. */
export function proposalRefusal(b: ElectionProposalBody): string | null {
  if (typeof b.title !== 'string' || !TITLE.test(b.title) || b.title.trim() === '')
    return 'its title is 1 to 120 printable characters';
  if (b.type !== 'o' && b.type !== 'a') return 'its type is o or a';
  if (typeof b.election !== 'string' || !/^election-\d{1,15}$/.test(b.election))
    return 'its id is election- and an instant';
  if (
    !Array.isArray(b.keyholders) ||
    b.keyholders.some((k) => typeof k !== 'string' || k.trim() === '')
  )
    return 'its keyholders are named';
  if (!Number.isInteger(b.threshold)) return 'its threshold is a whole number';
  const kh = keyholderRefusal(b.keyholders, b.threshold);
  if (kh) return kh;
  if (!Array.isArray(b.tags) || b.tags.some((t) => typeof t !== 'string'))
    return 'its tags are text';
  if (typeof b.instructions !== 'string' || b.instructions.length > MAX_INSTRUCTIONS)
    return `its instructions are at most ${MAX_INSTRUCTIONS} characters`;
  const t = b.timeline as Readonly<Record<string, unknown>> | null;
  if (
    t === null ||
    typeof t !== 'object' ||
    Object.keys(t).length !== EVENTS.length ||
    !EVENTS.every((e) => Number.isSafeInteger(t[e]))
  )
    return 'its timeline names every event once, at a whole instant';
  if (!EVENTS.every((e, i) => i === 0 || (t[EVENTS[i - 1]!] as number) <= (t[e] as number)))
    return 'its events run in order';
  if (b.date !== t.closed) return 'its date is when it closes';
  if (!Number.isSafeInteger(b.revisionDeadline) || b.revisionDeadline > b.date)
    return 'its revision deadline is on or before its date';
  if (!Number.isSafeInteger(b.ballotDeadline) || b.ballotDeadline > b.date)
    return 'its ballot deadline is on or before its date';
  return null;
}

/** The entity of an election proposal. */
export const proposalEntity = (authority: string, election: string): string =>
  `authority/${authority}/election/${election}`;

/** An officer's proposal of an election, naming the authority record it is of. */
export function proposeElection(
  officer: string,
  authorityRecord: string,
  body: ElectionProposalBody,
  at: number,
): Rec<ElectionProposalBody> {
  const bad = proposalRefusal(body);
  if (bad) throw new Error(bad);
  return record({
    concept: key(ELECTION_PROPOSAL),
    author: officer,
    stamp: at,
    entity: proposalEntity(body.authority, body.election),
    refs: [{ role: 'of', target: authorityRecord }],
    body,
  });
}

export interface ElectionSummary {
  readonly id: string;
  readonly title: string | null;
  readonly date: number | null;
}

/**
 * Upstream's `elections` read over an authority's proposals: current (signed to the `mel` threshold,
 * not yet past their date), proposed (fewer signers) and history (signed, and past their date).
 */
export function electionsOf(
  log: PenLog,
  authority: string,
  melThreshold: number,
  now: number,
): {
  readonly current: readonly ElectionSummary[];
  readonly proposed: readonly { id: string; revision: number; signers: number }[];
  readonly history: readonly ElectionSummary[];
} {
  const proposals = log
    .records()
    .filter(
      (r): r is Rec<ElectionProposalBody> =>
        r.concept === key(ELECTION_PROPOSAL) &&
        (r.body as ElectionProposalBody).authority === authority,
    )
    .sort((a, b) => a.stamp - b.stamp || (a.id < b.id ? -1 : 1));
  const view = (p: Rec<ElectionProposalBody>): ElectionSummary => ({
    id: p.body.election,
    title: p.body.title,
    date: p.body.date,
  });
  // Co-signatures come with `task-sign`; until then the proposer's own is the only one.
  const signers = (_p: Rec<ElectionProposalBody>): number => 1;
  const signed = proposals.filter((p) => signers(p) >= melThreshold);
  return {
    current: signed.filter((p) => p.body.date >= now).map(view),
    proposed: proposals
      .filter((p) => signers(p) < melThreshold)
      .map((p) => ({ id: p.body.election, revision: 0, signers: signers(p) })),
    history: signed.filter((p) => p.body.date < now).map(view),
  };
}

type Body = Readonly<Record<string, unknown>>;

/**
 * Who manages an authority's elections at `at` (the `mel` scope), or its ballots (`ceb`): the
 * officers of its administration in effect then who hold the scope, and how many of them must sign
 * (the scope's threshold, 1 when the administration sets none). Null when the log holds no administration of the authority yet.
 */
export function managersOf(
  log: PenLog,
  authority: string,
  at: number,
  scope: 'mel' | 'ceb' | 'vrg' = 'mel',
): { readonly threshold: number; readonly officers: readonly string[] } | null {
  const admins = log
    .records()
    .filter(
      (r) =>
        r.concept === key(ADMIN) &&
        (r.body as Body).authority === authority &&
        Number((r.body as Body).effectiveAt) <= at,
    )
    .sort((a, b) => Number((b.body as Body).effectiveAt) - Number((a.body as Body).effectiveAt));
  const admin = admins[0];
  if (!admin) return null;
  const b = admin.body as Body;
  const policies = Array.isArray(b.thresholds) ? (b.thresholds as Body[]) : [];
  const mel = policies.find((p) => p.policy === scope);
  const officers = log
    .records()
    .filter((r) => {
      const o = r.body as Body;
      return (
        r.concept === key(OFFICER) &&
        o.authority === authority &&
        o.admin === b.effectiveAt &&
        Array.isArray(o.scopes) &&
        (o.scopes as unknown[]).includes(scope)
      );
    })
    .map((r) => String((r.body as Body).user));
  return { threshold: typeof mel?.threshold === 'number' ? mel.threshold : 1, officers };
}

export type Tier = 'public' | 'selective' | 'private';
export type Requirement = 'required' | 'optional';

export interface FieldBody {
  readonly election: string;
  readonly fieldName: string;
  readonly tier: Tier;
  readonly requirement: Requirement;
}

export const FIELD_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
export const TIERS: readonly Tier[] = ['public', 'selective', 'private'];
export const REQUIREMENTS: readonly Requirement[] = ['required', 'optional'];

/** Upstream's default registration questions (`DEFAULT_ELECTION_REGISTRATION_POLICY`), in order. */
export const DEFAULT_QUESTIONS: readonly Omit<FieldBody, 'election'>[] = [
  { fieldName: 'firstName', tier: 'public', requirement: 'required' },
  { fieldName: 'lastName', tier: 'public', requirement: 'required' },
  { fieldName: 'dob', tier: 'private', requirement: 'required' },
  { fieldName: 'email', tier: 'private', requirement: 'required' },
  { fieldName: 'phone', tier: 'private', requirement: 'required' },
  { fieldName: 'addressLine1', tier: 'private', requirement: 'required' },
  { fieldName: 'addressLine2', tier: 'private', requirement: 'optional' },
  { fieldName: 'addressLine3', tier: 'private', requirement: 'optional' },
];

/** The entity of a registration question of an election proposal. */
export const fieldEntity = (proposalEntity: string, fieldName: string): string =>
  `${proposalEntity}/field/${fieldName}`;

/** The default registration questions of a proposed election, each of the proposal. */
export function defaultQuestions(
  officer: string,
  proposal: Rec<ElectionProposalBody>,
  at: number,
): Rec<FieldBody>[] {
  return DEFAULT_QUESTIONS.map((q) =>
    record({
      concept: key(REGISTRATION_FIELD),
      author: officer,
      stamp: at,
      entity: fieldEntity(proposal.entity, q.fieldName),
      refs: [{ role: 'of', target: proposal.id }],
      body: { election: proposal.body.election, ...q },
    }),
  );
}

/** The events upstream requires strictly increasing (`TIMELINE_STRICT_CHAIN`). */
const STRICT_CHAIN: readonly ElectionEvent[] = EVENTS.filter(
  (e) => e !== 'registrationEnds' && e !== 'ballotsFinal',
);

/** Upstream's `findTimelineOrderViolation`: the first pair of the strict chain not increasing. */
export function timelineOrderViolation(t: Timeline): boolean {
  return STRICT_CHAIN.some((e, i) => i > 0 && t[STRICT_CHAIN[i - 1]!] >= t[e]);
}

const iso = (ms: number): string => `${new Date(ms).toISOString().slice(0, 19)}Z`;
const DAY_MS = 86_400_000;

/**
 * The conflicts upstream's engine refuses a revised timeline for (`assertTimelineAcceptable`, after
 * the strict chain): a preparation event after voting starts, ballots final after the ballot
 * deadline, a preparation event or voting past election day, or the close before the election's
 * date. Its message, as upstream's `TimelineInvalidError` writes it, or null.
 */
export function timelineConflicts(
  t: Timeline,
  election: { readonly date: number; readonly ballotDeadline: number },
  method: string,
): string | null {
  const found: { code: string; event: string; detail: string }[] = [];
  for (const e of ['registrationEnds', 'ballotsFinal'] as const)
    if (t[e] > t.votingStarts)
      found.push({
        code: 'OUT_OF_ORDER',
        event: e,
        detail: `${e} (${iso(t[e])}) falls after votingStarts (${iso(t.votingStarts)})`,
      });
  if (t.ballotsFinal > election.ballotDeadline)
    found.push({
      code: 'BALLOTS_FINAL_AFTER_DEADLINE',
      event: 'ballotsFinal',
      detail: `ballotsFinal (${iso(t.ballotsFinal)}) falls after Election.BallotDeadline (${iso(election.ballotDeadline)})`,
    });
  const d = new Date(election.date);
  const dayEnd = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) + DAY_MS;
  for (const e of ['registrationEnds', 'ballotsFinal', 'votingStarts'] as const)
    if (t[e] >= dayEnd)
      found.push({
        code: 'EVENT_AFTER_ELECTION_DATE',
        event: e,
        detail: `${e} (${iso(t[e])}) falls after the end of election day (Election.Date ${iso(election.date)})`,
      });
  if (t.closed < election.date)
    found.push({
      code: 'CLOSED_BEFORE_ELECTION_DATE',
      event: 'closed',
      detail: `closed (${iso(t.closed)}) precedes Election.Date (${iso(election.date)})`,
    });
  if (found.length === 0) return null;
  return (
    `${method}: the election timeline would make voters' apps refuse this election: ` +
    found.map((c) => `${c.code}(${c.event})`).join(', ') +
    ` -- ${found.map((c) => c.detail).join('; ')}`
  );
}
