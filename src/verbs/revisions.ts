/**
 * The officer's unsigned election changes (plan 2.2): `keyholder-policy`, `revise-election` and
 * `withdraw-ballot`, with upstream's arguments, refusal order and answer fields (`vote-cli`
 * `keyholder-policy.ts` and `election-config-verbs.ts`, `workflows` `election-setup.ts`, read at
 * a8b3835).
 *
 * Upstream writes these with no signature. vt keeps them as private drafts on this peer
 * (`src/election/drafts.ts`; ADR-0007, amendment of 2026-12-11; deviation X9): nothing here opens
 * the officer's key or reaches the network. The officer's own reads show the drafts as upstream
 * shows its unsigned rows: a proposed revision with no signers, a withdrawn ballot unlocked.
 *
 * @module
 */

import { lstatSync, readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';

import type { Rec } from '@cosys/meta';

import { BALLOT_PROPOSAL, INVITATION, key } from '../concepts';
import type { Answer } from '../ctl/protocol';
import type { Peer, Registry } from '../daemon/peer';
import { ballotConfirmation, type BallotProposalBody } from '../election/ballots';
import {
  revisionDraft,
  revisionDraftOf,
  withdrawalDraft,
  withdrawalOf,
  type RevisionDraftBody,
} from '../election/drafts';
import {
  EVENTS,
  keyholderRefusal,
  managersOf,
  timelineConflicts,
  timelineOrderViolation,
  type ElectionProposalBody,
  type Timeline,
} from '../election/setup';
import { currentElection, openConfigElection, party, pick } from './elections';
import { held, openOfficerNetwork } from './officer';
import { Refusal, networkVerbError, verbRefusal } from './refusals';

type Json = Readonly<Record<string, unknown>>;

const THRESHOLD = /^\d{1,3}$/;
const BALLOT_ID = /^[A-Za-z0-9._-]{1,80}$/;
const MAX_INSTRUCTIONS = 20000;
/** Upstream's `SECRET_SOURCE_MAX_BYTES`. */
const SECRET_MAX_BYTES = 16384;

/** Upstream's `checkElectionKeyholders`: blank names dropped, then the keyholder policy. */
function checkKeyholders(
  names: readonly string[],
  threshold: number,
): { keyholders: string[]; threshold: number } {
  const clean = names.map((n) => n.trim()).filter(Boolean);
  if (clean.length === 0) throw verbRefusal('no-keyholders');
  const t = Math.trunc(threshold);
  const bad = keyholderRefusal(clean, t);
  if (bad) throw verbRefusal(bad);
  return { keyholders: clean, threshold: Math.max(0, t) };
}

/** Seats invited so far: the election's keyholder invitations. */
async function invitedSeats(peer: Peer, election: string): Promise<number> {
  const seats = new Set(
    (await held(peer))
      .records()
      .filter(
        (r) =>
          r.concept === key(INVITATION) &&
          (r.body as Json).type === 'k' &&
          (r.body as Json).election === election,
      )
      .map((r) => r.entity),
  );
  return seats.size;
}

/**
 * Upstream's `proposeElectionRevision` and `adjustElection`, as a draft: the keyholder policy, the
 * strict chain of the timeline, then the engine's timeline rules; a newer draft supersedes the last.
 */
async function draftRevision(
  peer: Peer,
  me: string,
  election: Rec<ElectionProposalBody>,
  input: Omit<RevisionDraftBody, 'authority' | 'election' | 'revision'>,
): Promise<Rec<RevisionDraftBody>> {
  const kh = checkKeyholders(input.keyholders, input.threshold);
  if (timelineOrderViolation(input.timeline)) throw verbRefusal('timeline-order');
  const conflict = timelineConflicts(input.timeline, election.body, 'adjustElection');
  if (conflict) throw new Refusal('TimelineInvalidError', 'timeline-invalid', conflict);
  const drafts = await peer.drafts.log();
  const draft = revisionDraft(
    me,
    election,
    {
      ...input,
      keyholders: kh.keyholders,
      threshold: kh.threshold,
      authority: election.body.authority,
      election: election.body.election,
      // The current revision is the proposal's, which upstream numbers 0.
      revision: 1,
    },
    revisionDraftOf(drafts, election),
    Date.now(),
  );
  await peer.drafts.append(draft);
  return draft;
}

function names(v: unknown): string[] {
  if (typeof v !== 'string') throw verbRefusal('keyholders-invalid');
  return v
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function thresholdOf(v: unknown): number {
  if (typeof v !== 'string' || !THRESHOLD.test(v)) throw verbRefusal('threshold-invalid');
  return Number(v);
}

/** Upstream's `keyholder-policy`: read, check or propose the keyholder seats and threshold. */
async function keyholderPolicy(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const ms = (): number => Math.round(performance.now() - began);
  const a = pick(args, ['network', 'election', 'keyholders', 'threshold', 'check']);
  party(peer);
  if (a.check !== undefined && a.check !== true) throw verbRefusal('bad-arg');
  const hasPolicy = a.keyholders !== undefined || a.threshold !== undefined;
  if (a.check === true) {
    if (a.keyholders === undefined || a.threshold === undefined)
      throw verbRefusal('check-needs-policy');
    const r = checkKeyholders(names(a.keyholders), thresholdOf(a.threshold));
    return { mode: 'check', seats: r.keyholders.length, threshold: r.threshold, ms: ms() };
  }
  if (a.network === undefined) throw verbRefusal('network-required');
  if (a.election === undefined) throw verbRefusal('election-required');
  const { net, log, me } = await openOfficerNetwork(peer, { network: a.network });
  const authority = String((net.body as Json).authority);
  const election = currentElection(log, authority, a.election, Date.now());
  const b = election.body;
  if (!hasPolicy)
    return {
      mode: 'read',
      electionId: b.election,
      revision: 0,
      threshold: b.threshold,
      seats: b.keyholders.length,
      invitedSeats: await invitedSeats(peer, b.election),
      ms: ms(),
    };
  const keyholders = a.keyholders === undefined ? [...b.keyholders] : names(a.keyholders);
  const threshold = a.threshold === undefined ? b.threshold : thresholdOf(a.threshold);
  const draft = await draftRevision(peer, me, election, {
    type: b.type,
    keyholders,
    threshold,
    tags: b.tags,
    instructions: b.instructions,
    timeline: b.timeline,
  });
  return {
    mode: 'propose',
    electionId: b.election,
    proposedRevision: draft.body.revision,
    threshold,
    seats: keyholders.length,
    ms: ms(),
  };
}

/** Upstream's `readSecretSource`: an absolute path to a private file, read and trimmed. */
function readSecret(path: unknown): string {
  if (typeof path !== 'string' || !isAbsolute(path)) throw networkVerbError('secret-path-relative');
  let st;
  try {
    st = lstatSync(path);
  } catch {
    throw networkVerbError('secret-file-missing');
  }
  if (!st.isFile() || (st.mode & 0o077) !== 0 || st.size > SECRET_MAX_BYTES)
    throw new Refusal('PrivateFileError', 'private-file-refused', 'private file refused');
  return readFileSync(path, 'utf8').trim();
}

type RevisionPatch = Partial<Omit<RevisionDraftBody, 'authority' | 'election' | 'revision'>>;

/** Upstream's `parseRevisionFile`: every present field checked, in this order. */
function parseRevisionFile(text: string): RevisionPatch {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw verbRefusal('revision-file-invalid');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
    throw verbRefusal('revision-file-invalid');
  const r = raw as Json;
  const allowed = ['type', 'keyholders', 'threshold', 'tags', 'instructions', 'timeline'];
  if (Object.keys(r).some((k) => !allowed.includes(k)) || Object.keys(r).length === 0)
    throw verbRefusal('revision-file-invalid');
  const out: { -readonly [K in keyof RevisionPatch]: RevisionPatch[K] } = {};
  if (r.type !== undefined) {
    if (r.type !== 'o' && r.type !== 'a') throw verbRefusal('revision-type-invalid');
    out.type = r.type;
  }
  const strings = (v: unknown): v is string[] =>
    Array.isArray(v) && v.every((k) => typeof k === 'string');
  if (r.keyholders !== undefined) {
    if (!strings(r.keyholders)) throw verbRefusal('revision-keyholders-invalid');
    out.keyholders = r.keyholders;
  }
  if (r.threshold !== undefined) {
    if (!Number.isInteger(r.threshold)) throw verbRefusal('revision-threshold-invalid');
    out.threshold = r.threshold as number;
  }
  if (r.tags !== undefined) {
    if (!strings(r.tags)) throw verbRefusal('revision-tags-invalid');
    out.tags = r.tags;
  }
  if (r.instructions !== undefined) {
    if (typeof r.instructions !== 'string' || r.instructions.length > MAX_INSTRUCTIONS)
      throw verbRefusal('revision-instructions-invalid');
    out.instructions = r.instructions;
  }
  if (r.timeline !== undefined) {
    const t = r.timeline as Json | null;
    if (
      typeof t !== 'object' ||
      t === null ||
      Object.entries(t).some(
        ([k, v]) => !(EVENTS as readonly string[]).includes(k) || !Number.isInteger(v),
      )
    )
      throw verbRefusal('revision-timeline-invalid');
    out.timeline = t as Timeline;
  }
  return out;
}

/** Upstream's `revise-election`: the current revision with a revision file's fields laid over it. */
async function reviseElection(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const a = pick(args, ['network', 'election', 'revisionFile']);
  party(peer);
  if (typeof a.revisionFile !== 'string') throw verbRefusal('revision-file-required');
  const patch = parseRevisionFile(readSecret(a.revisionFile));
  const { me, election } = await openConfigElection(peer, a);
  const b = election.body;
  const draft = await draftRevision(peer, me, election, {
    type: patch.type ?? b.type,
    keyholders: patch.keyholders ?? b.keyholders,
    threshold: patch.threshold ?? b.threshold,
    tags: patch.tags ?? b.tags,
    instructions: patch.instructions ?? b.instructions,
    timeline: { ...b.timeline, ...(patch.timeline ?? {}) },
  });
  return {
    electionId: b.election,
    proposedRevision: draft.body.revision,
    fields: Object.keys(patch),
    ms: Math.round(performance.now() - began),
  };
}

/** Upstream's `withdraw-ballot`: the submitter withdraws a ballot still waiting for confirmation. */
async function withdrawBallot(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const a = pick(args, ['network', 'election', 'ballot']);
  party(peer);
  if (typeof a.ballot !== 'string' || !BALLOT_ID.test(a.ballot))
    throw verbRefusal('ballot-required');
  const { log, me, authority, election } = await openConfigElection(peer, a);
  const ballot = (await held(peer))
    .records()
    .find(
      (r): r is Rec<BallotProposalBody> =>
        r.concept === key(BALLOT_PROPOSAL) &&
        r.refs.some((x) => x.target === election.id) &&
        (r.body as BallotProposalBody).ballot === a.ballot,
    );
  const threshold = managersOf(log, authority, Date.now(), 'ceb')?.threshold ?? 1;
  const drafts = await peer.drafts.log();
  // Nothing open to withdraw (no such ballot, or withdrawn already) is a no-op, as upstream's is.
  let withdrawn = ballot !== undefined && withdrawalOf(drafts, ballot) !== undefined;
  if (ballot && !withdrawn) {
    const state = ballotConfirmation(ballot, me, threshold);
    if (state.confirmed) throw verbRefusal('ballot-confirmed'); // open: upstream's engine error
    if (ballot.author !== me) throw verbRefusal('not-submitter'); // open: upstream's engine error
    await peer.drafts.append(withdrawalDraft(me, ballot, Date.now()));
    withdrawn = true;
  }
  const state = ballot
    ? ballotConfirmation(ballot, me, threshold, withdrawn)
    : { locked: false, confirmed: false };
  return {
    electionId: election.body.election,
    ballotId: a.ballot,
    locked: state.locked,
    confirmed: state.confirmed,
    ms: Math.round(performance.now() - began),
  };
}

export const REVISION_VERBS: Registry = {
  'keyholder-policy': keyholderPolicy,
  'revise-election': reviseElection,
  'withdraw-ballot': withdrawBallot,
};
