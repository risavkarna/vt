/**
 * The officer verbs that change an administration (plan 2.1, second slice): `propose-admin` and
 * `cancel-admin-change`, with upstream's arguments, refusals and answers
 * (`vote-cli/src/verbs/officer/propose-admin.ts`, `cancel-admin-change.ts`).
 *
 * A change is built from the current administration, refused while another one is pending, and
 * takes effect at the second its delay ends: 300 s, or what a test run asks for with `--delay-ms`.
 * Each record is signed with the officer's key, which the approval token unseals, and validated as
 * every replica validates it before the peer's store takes it (`src/governance/admin.ts`).
 *
 * @module
 */

import { isAbsolute } from 'node:path';

import { type PenLog, type Rec } from '@cosys/meta';

import { ADMIN, ADMIN_PROPOSAL, AUTHORITY, USER, key } from '../concepts';
import type { Answer } from '../ctl/protocol';
import type { Peer } from '../daemon/peer';
import {
  ADMIN_CHANGE_DELAY_MS,
  RAD,
  cancellationRecord,
  currentAdmin,
  effectiveAtOf,
  holdersOf,
  officersOf,
  pendingChange,
  policiesFrom,
  promotionRecords,
  proposeRecords,
  sealed,
  seedThresholds,
  thresholdOf,
  thresholdsOf,
  toSecond,
  type Policy,
  type RosterEntry,
} from '../governance/admin';
import { ALL_SCOPES } from '../governance/found';
import { Signer } from '../signing';
import { canonicalOf } from '../translation/network';
import { validate, type Doorway } from '../validation';
import { TokenRefused } from '../vault';
import { assertTestParty, directoryOf, held, invitees, openNetwork, pickArgs } from './officer';
import { Refusal, approvalRefusal, verbRefusal } from './refusals';

type Body = Readonly<Record<string, unknown>>;
const bodyOf = (r: Rec): Body => r.body as Body;

export const APPROVAL_ARGS = ['tokenFile', 'approvalToken'] as const;
const PROPOSE_ARGS = [
  'network',
  'add',
  'edit',
  'remove',
  'title',
  'scopes',
  'threshold',
  'delayMs',
  ...APPROVAL_ARGS,
];
const CANCEL_ARGS = ['network', ...APPROVAL_ARGS];

/** Upstream's `PERSON_TEXT_RE`, for a title. */
export const PERSON_TEXT = /^[\p{L}\p{N} .,'()&-]{1,80}$/u;
const THRESHOLD = /^([a-z]{2,3})=(\d{1,3})$/;
const DELAY = /^\d{1,9}$/;
const ID8 = /^[0-9a-f]{8}$/;
const SCOPES: readonly string[] = ALL_SCOPES;

/** A comma list or a repeated flag, as upstream's `listArg` reads one. */
export function listArg(v: unknown): string[] {
  if (v === undefined) return [];
  const parts = (Array.isArray(v) ? v : [v]).flatMap((x) =>
    typeof x === 'string' ? x.split(',') : [String(x)],
  );
  return parts.map((p) => p.trim()).filter((p) => p.length > 0);
}

/** `scope=n` pairs, every scope one of the nine; the range is checked against the roster later. */
function parseThresholds(v: unknown): Record<string, number> | undefined {
  if (v === undefined) return undefined;
  const list = listArg(v);
  if (list.length === 0) throw verbRefusal('threshold-invalid');
  const out: Record<string, number> = {};
  for (const item of list) {
    const m = THRESHOLD.exec(item);
    if (m === null || !SCOPES.includes(m[1]!)) throw verbRefusal('threshold-invalid');
    out[m[1]!] = Number(m[2]);
  }
  return out;
}

/** A scope list; absent is all nine, as a founding officer holds. */
export function parseScopes(v: unknown): string[] {
  if (v === undefined) return [...ALL_SCOPES];
  const list = listArg(v);
  if (list.length === 0 || list.some((s) => !SCOPES.includes(s)))
    throw verbRefusal('scopes-invalid');
  return [...new Set(list)];
}

/** The one id among `ids` an 8-character prefix names. */
export function matchId8(ids: readonly string[], prefix: unknown, what: string): string {
  if (typeof prefix !== 'string' || !ID8.test(prefix)) throw verbRefusal(`${what}-required`);
  const hits = [...new Set(ids.filter((id) => id.slice(0, 8) === prefix))];
  if (hits.length === 0) throw verbRefusal(`${what}-unknown`);
  if (hits.length > 1) throw verbRefusal(`${what}-ambiguous`);
  return hits[0]!;
}

/** Upstream's `APPROVAL_TOKEN_RE`: base64url of 32 to 64 bytes, no padding. */
const APPROVAL_TOKEN = /^[A-Za-z0-9_-]{43,86}$/;

/**
 * Upstream's `withCallApproval`: the token this call names, by its file or carried in the call.
 * Neither is `token-absent`, both `token-ambiguous`, a path that is not absolute
 * `token-file-not-absolute`, and a carried token that is not base64url of 32 to 64 bytes
 * `token-refused`.
 */
export function approvalOf(args: Answer): string | Uint8Array {
  const hasFile = Object.hasOwn(args, 'tokenFile');
  const hasToken = Object.hasOwn(args, 'approvalToken');
  if (!hasFile && !hasToken) throw approvalRefusal('token-absent');
  if (hasFile && hasToken) throw approvalRefusal('token-ambiguous');
  if (hasFile) {
    const file = args['tokenFile'];
    if (typeof file !== 'string' || !isAbsolute(file))
      throw approvalRefusal('token-file-not-absolute');
    return file;
  }
  const text = args['approvalToken'];
  if (typeof text !== 'string' || !APPROVAL_TOKEN.test(text))
    throw approvalRefusal('token-refused');
  const bytes = Buffer.from(text, 'base64url');
  if (bytes.length < 32 || bytes.length > 64) throw approvalRefusal('token-refused');
  return new Uint8Array(bytes);
}

/**
 * Upstream's signer preflight: the token must open the officer's key. Reaching it is a prompt,
 * whether the token opens the key or not, as upstream's vault counts one. The caller zeroes the
 * key once the call is done with it, written or refused, as `found` does.
 */
export function officerKey(peer: Peer, token: string | Uint8Array): Uint8Array {
  peer.authPrompts++;
  try {
    return peer.vault.key(token).secret;
  } catch (e) {
    if (e instanceof TokenRefused) throw verbRefusal('token-refused');
    throw e;
  } finally {
    if (typeof token !== 'string') token.fill(0);
  }
}

/**
 * Signs each record, which is one more prompt, validates each as a replica would, then writes them
 * all, or none.
 */
export async function write(peer: Peer, records: readonly Rec[], signer: Signer): Promise<void> {
  peer.authPrompts++;
  let log: PenLog = await held(peer);
  const at: Doorway = {
    concepts: peer.concepts,
    directory: directoryOf(log),
    adminDelayMs: 0,
  };
  const signed = records.map((r) => signer.sign(r));
  for (const r of signed) {
    const v = validate(r, log, at);
    if (v !== 'valid') throw new Error(`${r.concept}: ${JSON.stringify(v)}`);
    log = log.append(r);
  }
  for (const r of signed) await peer.storage.append(r);
}

/** Upstream's engine refuses a roster that leaves nobody able to change the administration. */
const noRadHolder = (): Refusal =>
  new Refusal(
    'Error',
    'admin-no-rad-holder',
    'This change would leave nobody able to revise the administration',
    ['Error'],
  );

/**
 * The time a change is made: now, or the next second if a generation of this authority, the
 * founding one included, or another change already takes effect in the second this one would.
 * Upstream keys a generation by its authority and second, and its writes take longer than a
 * second, so two of its generations never share one.
 */
async function freeSecond(
  log: PenLog,
  authority: string,
  delayMs: number | undefined,
): Promise<number> {
  const taken = new Set(
    log
      .records()
      .filter(
        (r) =>
          (r.concept === key(ADMIN_PROPOSAL) || r.concept === key(ADMIN)) &&
          bodyOf(r).authority === authority,
      )
      .map((r) => toSecond(bodyOf(r).effectiveAt as number)),
  );
  let now = Date.now();
  while (taken.has(effectiveAtOf(now, delayMs))) {
    await new Promise((r) => setTimeout(r, 1001 - (now % 1000)));
    now = Date.now();
  }
  return now;
}

/** Each officer's name in this network, by user id. */
const namesOf = (log: PenLog): Map<string, string> =>
  new Map(
    log
      .records()
      .filter((r) => r.concept === key(USER))
      .map((r) => [String(bodyOf(r).id), String(bodyOf(r).name)]),
  );

async function proposeAdmin(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  pickArgs(args, PROPOSE_ARGS);
  assertTestParty(peer);
  const modes = (['add', 'edit', 'remove'] as const).filter((k) => args[k] !== undefined);
  if (modes.length > 1) throw verbRefusal('change-ambiguous');
  const overrides = parseThresholds(args['threshold']);
  if (modes.length === 0 && overrides === undefined) throw verbRefusal('change-required');
  const mode = modes[0];
  const title = args['title'];
  if (
    (mode === 'add' || mode === 'edit') &&
    (typeof title !== 'string' || !PERSON_TEXT.test(title))
  )
    throw verbRefusal('title-required');
  if (mode === 'edit' && args['scopes'] === undefined) throw verbRefusal('scopes-required');
  if (
    (mode === undefined || mode === 'remove') &&
    (title !== undefined || args['scopes'] !== undefined)
  )
    throw verbRefusal('bad-arg');
  const scopes = mode === 'add' || mode === 'edit' ? parseScopes(args['scopes']) : [];
  let delayMs: number | undefined;
  if (args['delayMs'] !== undefined) {
    const d = args['delayMs'];
    if (typeof d !== 'string' || !DELAY.test(d) || Number(d) > ADMIN_CHANGE_DELAY_MS)
      throw verbRefusal('delay-invalid');
    delayMs = Number(d);
  }
  const token = approvalOf(args);

  const { log, net, me } = await openNetwork(peer, args['network']);
  const secret = officerKey(peer, token);
  try {
    return await propose(peer, args, log, net, me, new Signer(me, 'person', secret), {
      mode,
      title,
      scopes,
      overrides,
      delayMs,
      began,
    });
  } finally {
    secret.fill(0);
  }
}

interface Proposal {
  readonly mode: 'add' | 'edit' | 'remove' | undefined;
  readonly title: unknown;
  readonly scopes: readonly string[];
  readonly overrides: Readonly<Record<string, number>> | undefined;
  readonly delayMs: number | undefined;
  readonly began: number;
}

/** `propose-admin` after the preflight: upstream's engine, from the pending check to the write. */
async function propose(
  peer: Peer,
  args: Answer,
  log: PenLog,
  net: Rec,
  me: string,
  signer: Signer,
  { mode, title, scopes, overrides, delayMs, began }: Proposal,
): Promise<Answer> {
  const authorityId = String(bodyOf(net).authority);
  if (pendingChange(log.records(), authorityId, Date.now()))
    throw verbRefusal('admin-change-pending');
  const current = currentAdmin(log.records(), authorityId, Date.now());
  const authority = log.records().find((r) => r.concept === key(AUTHORITY));
  if (!current || !authority) throw verbRefusal('authority-unreadable');
  const officers = officersOf(log.records(), current).map((o) => bodyOf(o));

  const policies = bodyOf(current).thresholds as Policy[];
  let thresholds: readonly Policy[] = policies;
  if (overrides !== undefined) {
    const count = officers.length + (mode === 'add' ? 1 : mode === 'remove' ? -1 : 0);
    const max = Math.max(1, count);
    for (const n of Object.values(overrides))
      if (n < 1 || n > max) throw verbRefusal('threshold-invalid');
    thresholds = policiesFrom({ ...seedThresholds(policies, count), ...overrides });
  }

  // The change is built from the current roster, in its order.
  const ids = officers.map((o) => String(o.user));
  let built: { user: string; title: string; scopes: readonly string[] }[] = officers.map((o) => ({
    user: String(o.user),
    title: String(o.title),
    scopes: o.scopes as string[],
  }));
  if (mode === 'remove') {
    const id = matchId8(ids, args['remove'], 'officer');
    built = built.filter((o) => o.user !== id);
  } else if (mode === 'edit') {
    const id = matchId8(ids, args['edit'], 'officer');
    built = built.map((o) => (o.user === id ? { ...o, title: String(title), scopes } : o));
  } else if (mode === 'add') {
    // Upstream's `addAcceptedOfficerToRoster`: someone who accepted an officer invitation, read
    // now, and not on the roster already. They join under their own user record's name.
    const eligible = invitees(log, authorityId, Date.now()).map((i) => i.user);
    const id = matchId8(eligible, args['add'], 'invitee');
    built = [...built, { user: id, title: String(title), scopes }];
  }
  const names = namesOf(log);
  const roster: RosterEntry[] = built.map((o) => ({
    proposedName: names.get(o.user) ?? '',
    user: o.user,
    title: o.title,
    scopes: o.scopes,
  }));
  const radHolders = roster.filter((o) => o.scopes.includes(RAD)).length;
  const radNeed = thresholds.find((p) => p.policy === RAD)?.threshold ?? 1;
  if (radHolders === 0 || radNeed > radHolders) throw noRadHolder();

  const now = await freeSecond(log, authorityId, delayMs);
  const { proposal, session } = proposeRecords({
    authority,
    current,
    roster,
    thresholds,
    effectiveAt: effectiveAtOf(now, delayMs),
    by: me,
    at: now,
  });
  // One signature seals a change when the current `rad` threshold is one; above it, the change
  // waits for cosigns, which come with the signature tasks.
  const promoted = sealed(holdersOf(log.records(), current, RAD), thresholdOf(current, RAD), [me]);
  const records = promoted
    ? [proposal, session, ...promotionRecords(authority, proposal, session, me, now)]
    : [proposal, session];
  await write(peer, records, signer);
  return {
    effectiveAt: canonicalOf(effectiveAtOf(now, delayMs)),
    outcome: promoted ? 'promoted' : 'awaiting-co-signers',
    officers: built.map((o) => o.user.slice(0, 8)),
    thresholds: thresholdsOf(thresholds),
    signatures: 1,
    ms: Math.round(performance.now() - began),
  };
}

async function cancelAdminChange(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  pickArgs(args, CANCEL_ARGS);
  assertTestParty(peer);
  const token = approvalOf(args);
  const { log, net, me } = await openNetwork(peer, args['network']);
  const secret = officerKey(peer, token);
  try {
    return await cancel(peer, log, net, me, new Signer(me, 'person', secret), began);
  } finally {
    secret.fill(0);
  }
}

/** `cancel-admin-change` after the preflight. */
async function cancel(
  peer: Peer,
  log: PenLog,
  net: Rec,
  me: string,
  signer: Signer,
  began: number,
): Promise<Answer> {
  const authorityId = String(bodyOf(net).authority);
  const now = Date.now();
  const pending = pendingChange(log.records(), authorityId, now);
  if (!pending) throw verbRefusal('admin-change-not-pending');
  const p = bodyOf(pending.proposal);
  const current = currentAdmin(log.records(), authorityId, now);
  if (!current || !holdersOf(log.records(), current, RAD).includes(me))
    throw verbRefusal('admin-cancel-not-authorized');
  const generation = log
    .records()
    .find(
      (r) =>
        r.concept === key(ADMIN) &&
        bodyOf(r).authority === authorityId &&
        bodyOf(r).effectiveAt === p.effectiveAt,
    );
  const target = generation ?? pending.proposal;
  await write(peer, [cancellationRecord(target, me, now)], signer);
  return {
    cancelled: canonicalOf(p.effectiveAt as number),
    signatures: 1,
    ms: Math.round(performance.now() - began),
  };
}

export const ADMIN_CHANGE_VERBS = {
  'propose-admin': proposeAdmin,
  'cancel-admin-change': cancelAdminChange,
};
