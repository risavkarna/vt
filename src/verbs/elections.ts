/**
 * The officer's election verbs of plan 2.2's first slice: `create-election` and `elections`, with
 * upstream's arguments, refusal codes and answer fields (`vote-cli` `create-election.ts` and
 * `election-config-verbs.ts` `runElections`, read at a8b3835).
 *
 * `create-election` checks its arguments in upstream's order (the allowed keys, the party, the
 * network, the title, keyholders, threshold, type, tags, instructions and the timeline), then the
 * approval token, then writes one `ELECTION_PROPOSAL` and its default registration questions (`src/election/setup.ts`) signed with the
 * officer's key, validated as every replica validates it before the store takes it. `elections`
 * answers from the network's proposals.
 *
 * Open against upstream: an `approvalToken` given by value (only `tokenFile` opens the vault), and
 * co-signatures at a `mel` threshold above 1 (`task-sign`).
 *
 * @module
 */

import { randomBytes } from 'node:crypto';
import { linkSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

import type { PenLog, Rec } from '@cosys/meta';

import { AUTHORITY, BALLOT_PROPOSAL, ELECTION_PROPOSAL, key } from '../concepts';
import type { Answer } from '../ctl/protocol';
import type { Peer, Registry } from '../daemon/peer';
import { userIdOf } from '../governance/found';
import {
  BALLOT_ID,
  MAX_DESCRIPTION,
  MAX_OPTIONS,
  MAX_QUESTIONS,
  MIN_OPTIONS,
  ballotConfirmation,
  submitBallot,
  type BallotProposalBody,
  type Question,
} from '../election/ballots';
import {
  MAX_INSTRUCTIONS,
  TITLE,
  cliTimeline,
  defaultQuestions,
  electionsOf,
  keyholderRefusal,
  managersOf,
  proposeElection,
  timelineArgs,
  type ElectionProposalBody,
} from '../election/setup';
import { seenOf } from '../election/confirm';
import { revisionDraftOf } from '../election/drafts';
import { witnessKey } from '../daemon/witness';
import { declareWitness } from '../election/witness';
import { Signer } from '../signing';
import { validate } from '../validation';
import { TokenRefused } from '../vault';
import { directoryOf, held, openOfficerNetwork } from './officer';
import { Refusal, tokenRefused, verbRefusal } from './refusals';

const PRODUCTION_PARTY = 'votetorrent';
const DEFAULT_TITLE = 'vt-election';
const DEFAULT_KEYHOLDERS = ['kh-a', 'kh-b'];
const THRESHOLD = /^\d{1,3}$/;
const TYPES: Readonly<Record<string, 'o' | 'a'>> = { official: 'o', adhoc: 'a' };
const CREATE_ARGS = [
  'network',
  'title',
  'keyholders',
  'threshold',
  'type',
  'tags',
  'instructions',
  'leadMs',
  'windowMs',
  'tokenFile',
  'approvalToken',
];

/** Upstream's `ApprovalRefusal`. */
const approvalRefusal = (code: string): Refusal =>
  new Refusal('ApprovalRefusal', code, `approval refused (${code})`);

const csv = (v: unknown, fallback: readonly string[], code: string): string[] => {
  if (v === undefined) return [...fallback];
  if (typeof v !== 'string') throw verbRefusal(code);
  return v
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
};

/** The approval token's file, as upstream's `withCallApproval` checks the two ways to give it. */
export function approvalFile(a: Json): string {
  const hasFile = Object.hasOwn(a, 'tokenFile');
  const hasToken = Object.hasOwn(a, 'approvalToken');
  if (!hasFile && !hasToken) throw approvalRefusal('token-absent');
  if (hasFile && hasToken) throw approvalRefusal('token-ambiguous');
  if (hasToken) throw approvalRefusal('token-refused'); // open: a token by value
  if (typeof a.tokenFile !== 'string' || !isAbsolute(a.tokenFile))
    throw approvalRefusal('token-file-not-absolute');
  return a.tokenFile;
}

export function party(peer: Peer): void {
  const p = peer.info.party.trim();
  if (p === '') throw verbRefusal('party-missing');
  if (p.toLowerCase() === PRODUCTION_PARTY) throw verbRefusal('production-party');
}

async function createElection(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  // The colocation label the daemon strips; a direct caller may still pass it.
  const a = Object.fromEntries(Object.entries(args).filter(([k]) => k !== 'peer'));
  if (Object.keys(a).some((k) => !CREATE_ARGS.includes(k))) throw verbRefusal('bad-arg');
  party(peer);
  if (a.network === undefined) throw verbRefusal('network-required');
  const title = a.title === undefined ? DEFAULT_TITLE : a.title;
  if (typeof title !== 'string' || !TITLE.test(title)) throw verbRefusal('title-invalid');
  const keyholders = csv(a.keyholders, DEFAULT_KEYHOLDERS, 'keyholders-invalid');
  const thresholdText = a.threshold === undefined ? '2' : a.threshold;
  if (typeof thresholdText !== 'string' || !THRESHOLD.test(thresholdText))
    throw verbRefusal('threshold-invalid');
  const threshold = Number(thresholdText);
  const typeKey = a.type === undefined ? 'official' : a.type;
  if (typeof typeKey !== 'string' || !Object.hasOwn(TYPES, typeKey))
    throw verbRefusal('type-invalid');
  const tags = csv(a.tags, [], 'tags-invalid');
  const instructions = a.instructions === undefined ? `# ${title}` : a.instructions;
  if (typeof instructions !== 'string' || instructions.length > MAX_INSTRUCTIONS)
    throw verbRefusal('instructions-invalid');
  const parsed = timelineArgs(a.leadMs, a.windowMs);
  if ('refused' in parsed) throw verbRefusal(parsed.refused);
  const now = Date.now();
  const built = cliTimeline(now, parsed.leadMs, parsed.windowMs);

  const tokenFile = approvalFile(a);

  const { net, log } = await openOfficerNetwork(peer, { network: a.network });
  const authority = String((net.body as Readonly<Record<string, unknown>>).authority);
  const authorityRecord = log
    .records()
    .find(
      (r) => r.concept === key(AUTHORITY) && (r.body as { id?: unknown }).id === authority,
    ) as Rec;

  if (peer.vault.publicKey() !== null) peer.authPrompts++;
  let secret: Uint8Array;
  try {
    ({ secret } = peer.vault.key(tokenFile));
  } catch (e) {
    if (e instanceof TokenRefused) throw tokenRefused(e.operation);
    throw e;
  }
  try {
    // Upstream's workflow, after the token's preflight: a blank title, then the keyholder policy.
    if (title.trim() === '') throw verbRefusal('title-required');
    if (keyholders.length === 0) throw verbRefusal('no-keyholders');
    const kh = keyholderRefusal(keyholders, threshold);
    if (kh) throw verbRefusal(kh);
    const me = userIdOf(peer.vault.publicKey() ?? '');
    const managers = managersOf(log, authority, now);
    if (!managers || !managers.officers.includes(me)) throw verbRefusal('not-an-officer');
    const body: ElectionProposalBody = {
      authority,
      election: `election-${now}`,
      title,
      type: TYPES[typeKey]!,
      date: built.date,
      revisionDeadline: built.votingStarts,
      ballotDeadline: built.votingStarts,
      keyholders,
      threshold,
      tags,
      instructions,
      timeline: built.timeline,
    };
    // One approval signs the proposal and its default questions, as upstream batches them.
    const signer = new Signer(me, 'person', secret);
    const proposal = proposeElection(me, authorityRecord.id, body, now);
    // The officer's peer declares its own witness box as the election's TSA (X3, plan 4.3).
    const tsa = witnessKey(peer);
    const unsigned: Rec[] = [
      proposal,
      ...defaultQuestions(me, proposal, now),
      declareWitness(me, proposal, { election: body.election, tsa: tsa.name, key: tsa.key }, now),
    ];
    const signed = unsigned.map((r) => signer.sign(r));
    // Upstream's vault opens the key once for the preflight and once for the batched signature.
    peer.authPrompts++;
    let all = await held(peer);
    const at = { concepts: peer.concepts, directory: directoryOf(all) };
    // Every record is checked before any is written, so an election is all written or none is.
    for (const r of signed) {
      if (validate(r, all, at) !== 'valid') throw verbRefusal('election-invalid');
      all = all.append(r);
    }
    for (const r of signed) await peer.storage.append(r);
    const after = electionsOf(
      log.append(signed[0] as Rec<ElectionProposalBody>),
      authority,
      managers.threshold,
      now,
    );
    return {
      electionId: body.election,
      defaultQuestions: 'written',
      authorityId8: authority.slice(-8),
      title,
      threshold,
      seats: keyholders.length,
      leadMs: parsed.leadMs,
      windowMs: parsed.windowMs,
      belowProvenDefaults: parsed.belowProvenDefaults,
      votingStartsAt: new Date(built.votingStarts).toISOString(),
      closedAt: new Date(built.date).toISOString(),
      electionCount: after.current.length,
      // One approval for the batch, as upstream's batched signer counts it.
      signatures: 1,
      ms: Math.round(performance.now() - began),
    };
  } finally {
    secret.fill(0);
  }
}

/** An authority's election proposals, oldest first. */
function proposalsOf(log: PenLog, authority: string): Rec<ElectionProposalBody>[] {
  return log
    .records()
    .filter(
      (r): r is Rec<ElectionProposalBody> =>
        r.concept === key(ELECTION_PROPOSAL) &&
        (r.body as ElectionProposalBody).authority === authority,
    )
    .sort((a, b) => a.stamp - b.stamp || (a.id < b.id ? -1 : 1));
}

async function elections(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const a = Object.fromEntries(Object.entries(args).filter(([k]) => k !== 'peer'));
  if (Object.keys(a).some((k) => k !== 'network')) throw verbRefusal('bad-arg');
  party(peer);
  const { net, log } = await openOfficerNetwork(peer, { network: a.network });
  const authority = String((net.body as Readonly<Record<string, unknown>>).authority);
  const now = Date.now();
  const managers = managersOf(log, authority, now);
  const view = electionsOf(log, authority, managers?.threshold ?? 1, now);
  // This officer's own revision drafts, unsigned, as upstream lists its unsigned revisions.
  const drafts = await peer.drafts.log();
  const revisions = proposalsOf(log, authority)
    .filter((p) => view.current.some((e) => e.id === p.body.election))
    .flatMap((p) => {
      const d = revisionDraftOf(drafts, p);
      return d ? [{ id: p.body.election, revision: d.body.revision, signers: 0 }] : [];
    });
  return {
    current: view.current.map((e) => ({ ...e })),
    proposed: [...view.proposed.map((p) => ({ ...p })), ...revisions],
    history: view.history.map((e) => ({ ...e })),
    ms: Math.round(performance.now() - began),
  };
}

export const ELECTION_ID = /^[A-Za-z0-9._-]{1,128}$/;
const BALLOT_ARGS = [
  'network',
  'election',
  'ballotId',
  'ballotFile',
  'description',
  'tokenFile',
  'approvalToken',
];
const MAX_BALLOT_FILE_BYTES = 65536;
const BASE36 = 'abcdefghijklmnopqrstuvwxyz0123456789';
const base36 = (n: number): string => Array.from(randomBytes(n), (b) => BASE36[b % 36]!).join('');

type Json = Readonly<Record<string, unknown>>;
const isRecord = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string' && v.length > 0;

/** Upstream's ballot file: `{ questions: [{ code, title, options: [{ code, title }] }], districts? }`. */
function readBallotFile(path: unknown): { questions: Question[]; districts: string[] } {
  const bad = (): never => {
    throw verbRefusal('ballot-file-invalid');
  };
  if (typeof path !== 'string' || !isAbsolute(path)) return bad();
  let parsed: unknown;
  try {
    const st = lstatSync(path);
    if (!st.isFile() || st.size > MAX_BALLOT_FILE_BYTES) return bad();
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return bad();
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.questions)) return bad();
  const qs = parsed.questions as unknown[];
  if (qs.length < 1 || qs.length > MAX_QUESTIONS) return bad();
  const questions = qs.map((q, i): Question => {
    if (!isRecord(q) || !isStr(q.code) || !isStr(q.title) || !Array.isArray(q.options))
      return bad();
    const os = q.options as unknown[];
    if (os.length < MIN_OPTIONS || os.length > MAX_OPTIONS) return bad();
    const options = os.map((o) =>
      isRecord(o) && isStr(o.code) && isStr(o.title) ? { code: o.code, title: o.title } : bad(),
    );
    return { code: q.code, title: q.title, instructions: '', options, sequence: i };
  });
  let districts: string[] = [];
  if (parsed.districts !== undefined) {
    if (!Array.isArray(parsed.districts) || !(parsed.districts as unknown[]).every(isStr))
      return bad();
    districts = parsed.districts as string[];
  }
  return { questions, districts };
}

/** Writes a new 0600 file, never over one; false when it is there already (upstream's `createPrivateFileOnce`). */
export function privateFileOnce(path: string, data: string): boolean {
  const tmp = `${path}.${base36(8)}.tmp`;
  try {
    writeFileSync(tmp, data, { mode: 0o600, flag: 'wx' });
    try {
      linkSync(tmp, path);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false;
      throw e;
    }
    return true;
  } finally {
    rmSync(tmp, { force: true });
  }
}

/** The current election a call names: upstream's `openElection`. */
export function currentElection(
  log: PenLog,
  authority: string,
  id: unknown,
  now: number,
): Rec<ElectionProposalBody> {
  if (typeof id !== 'string' || !ELECTION_ID.test(id)) throw verbRefusal('election-unknown');
  const managers = managersOf(log, authority, now);
  if (!electionsOf(log, authority, managers?.threshold ?? 1, now).current.some((e) => e.id === id))
    throw verbRefusal('election-unknown');
  return log
    .records()
    .find(
      (r) =>
        r.concept === key(ELECTION_PROPOSAL) &&
        (r.body as ElectionProposalBody).authority === authority &&
        (r.body as ElectionProposalBody).election === id,
    ) as Rec<ElectionProposalBody>;
}

/** The call's arguments without the colocation label; any other key is `bad-arg`. */
export function pick(args: Answer, allowed: readonly string[]): Json {
  const a = Object.fromEntries(Object.entries(args).filter(([k]) => k !== 'peer'));
  if (Object.keys(a).some((k) => !allowed.includes(k))) throw verbRefusal('bad-arg');
  return a;
}

/** Upstream's `openElection` of the configuration verbs: the id's shape first, then the network. */
export async function openConfigElection(
  peer: Peer,
  a: Json,
): Promise<{ log: PenLog; me: string; authority: string; election: Rec<ElectionProposalBody> }> {
  if (typeof a.election !== 'string' || !ELECTION_ID.test(a.election))
    throw verbRefusal('election-required');
  const { net, log, me } = await openOfficerNetwork(peer, { network: a.network });
  const authority = String((net.body as Json).authority);
  return { log, me, authority, election: currentElection(log, authority, a.election, Date.now()) };
}

/**
 * Upstream's `ballot-submit`: propose a ballot and submit it for confirmation. Without
 * `ballotFile` the default ballot is one question of two options, the first option's code a fresh
 * needle that goes only to a 0600 file in the peer's `secrets/`, written after the token opens.
 */
async function ballotSubmit(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const a = Object.fromEntries(Object.entries(args).filter(([k]) => k !== 'peer'));
  if (Object.keys(a).some((k) => !BALLOT_ARGS.includes(k))) throw verbRefusal('bad-arg');
  party(peer);
  if (a.network === undefined) throw verbRefusal('network-required');
  if (a.election === undefined) throw verbRefusal('election-required');
  const ballotId = a.ballotId;
  if (ballotId !== undefined && (typeof ballotId !== 'string' || !BALLOT_ID.test(ballotId)))
    throw verbRefusal('ballot-id-invalid');
  const description = a.description === undefined ? 'vt-ballot' : a.description;
  if (typeof description !== 'string' || description.length > MAX_DESCRIPTION)
    throw verbRefusal('description-invalid');
  let needle: string | undefined;
  let shape: { questions: Question[]; districts: string[] };
  if (a.ballotFile !== undefined) shape = readBallotFile(a.ballotFile);
  else {
    needle = `vt-needle-${base36(10)}`;
    shape = {
      questions: [
        {
          code: 'vt-q1',
          title: 'vt-q1',
          instructions: 'Choose one option.',
          options: [
            { code: needle, title: 'vt option one' },
            { code: 'vt-opt-b', title: 'vt-opt-b' },
          ],
          sequence: 0,
        },
      ],
      districts: [],
    };
  }
  const tokenFile = approvalFile(a);

  const now = Date.now();
  const { net, log } = await openOfficerNetwork(peer, { network: a.network });
  const authority = String((net.body as Json).authority);
  const election = currentElection(log, authority, a.election, now);

  if (peer.vault.publicKey() !== null) peer.authPrompts++;
  let secret: Uint8Array;
  try {
    ({ secret } = peer.vault.key(tokenFile));
  } catch (e) {
    if (e instanceof TokenRefused) throw tokenRefused(e.operation);
    throw e;
  }
  try {
    let needleFile: string | null = null;
    if (needle !== undefined) {
      mkdirSync(peer.secretsDir, { recursive: true, mode: 0o700 });
      needleFile = join(peer.secretsDir, `ballot-needle-${ballotId ?? base36(8)}.txt`);
      if (!privateFileOnce(needleFile, `${needle}\n`)) throw verbRefusal('needle-file-exists');
    }
    const me = userIdOf(peer.vault.publicKey() ?? '');
    const ceb = managersOf(log, authority, now, 'ceb');
    if (!ceb || !ceb.officers.includes(me)) throw verbRefusal('not-an-officer');
    const p0 = performance.now();
    const body: BallotProposalBody = {
      election: election.body.election,
      ballot: ballotId ?? `ballot-${election.body.election}-${now}`,
      description,
      districts: shape.districts,
      questions: shape.questions,
      submitterSigned: ceb.threshold > 1,
    };
    const signed = new Signer(me, 'person', secret).sign(submitBallot(me, election, body, now));
    // The key opens again only when the submitter signs, as upstream's lazy signer does.
    if (body.submitterSigned) peer.authPrompts++;
    const all = await held(peer);
    const at = { concepts: peer.concepts, directory: directoryOf(all) };
    if (validate(signed, all, at) !== 'valid') throw verbRefusal('ballot-invalid');
    const proposeMs = Math.round(performance.now() - p0);
    const s0 = performance.now();
    await peer.storage.append(signed);
    const submitMs = Math.round(performance.now() - s0);
    const view = ballotConfirmation(signed as Rec<BallotProposalBody>, me, ceb.threshold);
    return {
      electionId: election.body.election,
      ballotId: body.ballot,
      questions: shape.questions.length,
      options: shape.questions.reduce((n, q) => n + q.options.length, 0),
      needleFile,
      locked: view.locked,
      confirmed: view.confirmed,
      ownTaskOpen: view.ownTaskOpen,
      // The submitter signs only above a ceb threshold of 1, as upstream's lazy signer does.
      signatures: body.submitterSigned ? 1 : 0,
      proposeMs,
      submitMs,
      ms: Math.round(performance.now() - began),
    };
  } finally {
    secret.fill(0);
  }
}

/** Upstream's `election` read: one current election's details, and each ballot's confirmation state. */
async function election(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const a = Object.fromEntries(Object.entries(args).filter(([k]) => k !== 'peer'));
  if (Object.keys(a).some((k) => k !== 'network' && k !== 'election')) throw verbRefusal('bad-arg');
  party(peer);
  if (typeof a.election !== 'string' || !ELECTION_ID.test(a.election))
    throw verbRefusal('election-required');
  const { net, log, me } = await openOfficerNetwork(peer, { network: a.network });
  const authority = String((net.body as Json).authority);
  const now = Date.now();
  const e = currentElection(log, authority, a.election, now);
  const ceb = managersOf(log, authority, now, 'ceb');
  const drafts = await peer.drafts.log();
  // A ballot names its election's proposal, not the network, so it is read from the whole store.
  const all = (await held(peer)).records();
  const ballots = all
    .filter(
      (r): r is Rec<BallotProposalBody> =>
        r.concept === key(BALLOT_PROPOSAL) && r.refs.some((x) => x.target === e.id),
    )
    .sort((x, y) => x.stamp - y.stamp || (x.id < y.id ? -1 : 1))
    .map((b) => {
      const v = ballotConfirmation(b, me, ceb?.threshold ?? 1, seenOf(all, drafts, b));
      return { id: b.body.ballot, locked: v.locked, confirmed: v.confirmed };
    })
    // Upstream's `getBallots`: confirmed ballots first, then the proposed ones, each by id.
    .sort(
      (x, y) =>
        Number(y.confirmed) - Number(x.confirmed) || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0),
    );
  return {
    electionId: e.body.election,
    title: e.body.title,
    type: e.body.type,
    // Upstream numbers an election's first revision 0.
    revision: 0,
    keyholders: [...e.body.keyholders],
    keyholderThreshold: e.body.threshold,
    timeline: { ...e.body.timeline },
    ballots,
    ms: Math.round(performance.now() - began),
  };
}

export const ELECTION_VERBS: Registry = {
  'create-election': createElection,
  elections,
  'ballot-submit': ballotSubmit,
  election,
};
