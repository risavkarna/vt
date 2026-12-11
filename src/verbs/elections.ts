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

import { isAbsolute } from 'node:path';

import type { Rec } from '@cosys/meta';

import { AUTHORITY, key } from '../concepts';
import type { Answer } from '../ctl/protocol';
import type { Peer, Registry } from '../daemon/peer';
import { userIdOf } from '../governance/found';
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

function party(peer: Peer): void {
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

  // The approval token, as upstream's `withCallApproval` checks it.
  const hasFile = Object.hasOwn(a, 'tokenFile');
  const hasToken = Object.hasOwn(a, 'approvalToken');
  if (!hasFile && !hasToken) throw approvalRefusal('token-absent');
  if (hasFile && hasToken) throw approvalRefusal('token-ambiguous');
  if (hasToken) throw approvalRefusal('token-refused'); // open: a token by value
  if (typeof a.tokenFile !== 'string' || !isAbsolute(a.tokenFile))
    throw approvalRefusal('token-file-not-absolute');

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
    ({ secret } = peer.vault.key(a.tokenFile));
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
    const unsigned: Rec[] = [proposal, ...defaultQuestions(me, proposal, now)];
    const signed = unsigned.map((r) => signer.sign(r));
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
  return {
    current: view.current.map((e) => ({ ...e })),
    proposed: view.proposed.map((p) => ({ ...p })),
    history: view.history.map((e) => ({ ...e })),
    ms: Math.round(performance.now() - began),
  };
}

export const ELECTION_VERBS: Registry = {
  'create-election': createElection,
  elections,
};
