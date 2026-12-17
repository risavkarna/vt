/**
 * Officer `join` and keyholder `join` (verbs tracks 1 and 4, deviation X8): an authority device joins
 * a network from a voter join code, in upstream's arguments, order of checks, refusals and answer
 * (`vote-cli` `officer/join.ts` `authorityJoin`, `keyholder/join.ts`, `keyholder-args.ts`, and
 * `workflows` `authority-network-join.ts`, read at a8b3835).
 *
 * The keyholder's verb checks its own arguments first, as upstream's `parseKeyholderArgs` does, then
 * runs the same body as the officer's. The body checks the code against the expected name, the
 * expected fingerprint and the network hash before anything is touched, opens or provisions the
 * device's key under the token, refuses a peer that founded a network (upstream's founder guard),
 * and joins through the code's members as the voter's `join` does (`src/cadre.ts`).
 *
 * @module
 */

import { isAbsolute } from 'node:path';

import { bytesToHex, signingPublicKey } from '@cosys/crypto';

import type { Rec } from '@cosys/meta';

import { NETWORK, USER, USER_KEY, key } from '../concepts';
import type { Answer } from '../ctl/protocol';
import type { Peer, Registry } from '../daemon/peer';
import { KEY_LIFETIME_MS, MEMBER_KEY, userIdOf } from '../governance/found';
import { decodeJoinCode, digestOf, foundingOf, type JoinCode } from '../governance/join-code';
import { record } from '../records';
import { readPrivate } from '../secret-files';
import { Signer } from '../signing';
import { validate } from '../validation';
import { TokenRefused } from '../vault';
import { directoryOf, held as heldLog, networkByHash } from './officer';
import { Refusal, networkVerbError, tokenRefused } from './refusals';

export const JOIN_TIMEOUT_MIN_MS = 10_000;
export const JOIN_TIMEOUT_MAX_MS = 900_000;
export const JOIN_TIMEOUT_DEFAULT_MS = 420_000;
const SECRET_SOURCE_MAX_BYTES = 16_384;
const REASON = /^[a-z0-9-]{1,40}$/;
const NETWORK_HASH = /^[0-9a-f]{32}$/;
const PRODUCTION_PARTY = 'votetorrent';

/** Upstream's `KeyholderVerbError`, naming the argument at fault for `bad-args`. */
export const keyholderRefusal = (verb: string, code: string, arg?: string): Refusal =>
  new Refusal(
    'KeyholderVerbError',
    code,
    `keyholder ${verb} refused (${code})${arg === undefined ? '' : ` field=${arg}`}`,
  );

const privateFileError = (code: string): Refusal =>
  new Refusal('PrivateFileError', code, `private file refused (${code})`);

/** Upstream's `readSecretSource`: an absolute path to a private file, read and trimmed. */
function readSecretSource(path: unknown): string {
  if (typeof path !== 'string' || !isAbsolute(path)) throw networkVerbError('secret-path-relative');
  const got = readPrivate(path, SECRET_SOURCE_MAX_BYTES);
  if (got === null) throw networkVerbError('secret-file-missing');
  if (typeof got === 'object') throw privateFileError(got.fault);
  return got.trim();
}

/** Upstream's `checkArgs`: only these keys, each a string, the required ones present. */
function checkArgs(args: Answer, required: readonly string[], optional: readonly string[]) {
  const allowed = new Set([...required, ...optional, 'peer']);
  for (const k of Object.keys(args)) if (!allowed.has(k)) throw networkVerbError('unknown-arg');
  const out: Record<string, string> = {};
  for (const k of required) {
    if (typeof args[k] !== 'string') throw networkVerbError('bad-arg', k);
    out[k] = args[k] as string;
  }
  for (const k of optional) {
    if (!Object.hasOwn(args, k)) continue;
    if (typeof args[k] !== 'string') throw networkVerbError('bad-arg', k);
    out[k] = args[k] as string;
  }
  return out;
}

function timeoutOf(v: string | undefined): number {
  if (v === undefined) return JOIN_TIMEOUT_DEFAULT_MS;
  if (!/^\d{1,7}$/.test(v)) throw networkVerbError('bad-arg', 'timeoutMs');
  const n = Number(v);
  if (n < JOIN_TIMEOUT_MIN_MS || n > JOIN_TIMEOUT_MAX_MS)
    throw networkVerbError('bad-arg', 'timeoutMs');
  return n;
}

/** The founder guard: a peer that founded a network of its own, or whose code this is, may not join. */
async function founded(peer: Peer, code: JoinCode, me: string): Promise<boolean> {
  if (code.founder.user === me) return true;
  const log = await peer.storage.log();
  return log.some((r) => r.concept === key(NETWORK) && r.author === me && r.refs.length === 1);
}

/** Whether this peer already holds the network the code names. */
async function holds(peer: Peer, code: JoinCode): Promise<boolean> {
  if (!peer.recentNetworks.includes(code.networkHash)) return false;
  const founding = foundingOf(await peer.storage.log(), code.network);
  return founding.length > 0 && digestOf(founding) === code.digest;
}

/** Upstream's `authorityJoin`, for any authority device. */
export async function authorityJoin(peer: Peer, args: Answer): Promise<Answer> {
  const a = checkArgs(
    args,
    ['codeFile', 'expectName', 'expectFingerprintFile', 'networkHash'],
    ['tokenFile', 'userName', 'timeoutMs'],
  );
  // Upstream's `assertNetworkParty`: a test posture serves a test party only.
  if (peer.info.posture === 'test') {
    const party = peer.info.party.trim();
    if (party === '') throw networkVerbError('party-missing');
    if (party.toLowerCase() === PRODUCTION_PARTY) throw networkVerbError('production-party');
  }
  if (!NETWORK_HASH.test(a.networkHash!)) throw networkVerbError('bad-network-hash');
  const networkHash = a.networkHash!;
  const timeoutMs = timeoutOf(a.timeoutMs);
  const text = readSecretSource(a.codeFile);
  const fingerprint = readSecretSource(a.expectFingerprintFile);
  const dec = decodeJoinCode(text);
  if (!dec.ok) throw networkVerbError('preview-malformed');
  if (
    dec.code.name !== a.expectName ||
    dec.fingerprint !== fingerprint ||
    dec.code.networkHash !== networkHash
  )
    throw networkVerbError('preview-mismatch');
  // Upstream's `resolveVerbApproval`: a token file is required.
  if (a.tokenFile === undefined) throw networkVerbError('token-required');
  if (!isAbsolute(a.tokenFile)) throw networkVerbError('secret-path-relative');
  let pub: string;
  let secret: Uint8Array;
  // Upstream's `ensureAuthorityUser` makes the device's key on its first use without unwrapping it,
  // and unwraps the key it already holds to check the token against it on every later use.
  const held = peer.vault.publicKey() !== null;
  try {
    ({ secret } = peer.vault.key(a.tokenFile));
    pub = bytesToHex(signingPublicKey(secret));
  } catch (e) {
    if (e instanceof TokenRefused) throw tokenRefused(e.operation);
    throw e;
  }
  try {
    return await joinWith(peer, a, dec.code, networkHash, timeoutMs, pub, secret, held);
  } finally {
    secret.fill(0);
  }
}

async function joinWith(
  peer: Peer,
  a: { readonly userName?: string },
  code: JoinCode,
  networkHash: string,
  timeoutMs: number,
  pub: string,
  secret: Uint8Array,
  held: boolean,
): Promise<Answer> {
  const me = userIdOf(pub);
  if (held) peer.authPrompts++;
  const began = performance.now();
  const answer = (outcome: string, admittedVia: string, steps: string[]): Answer => ({
    networkHash8: networkHash.slice(0, 8),
    outcome,
    admittedVia,
    joinMs: Math.round(performance.now() - began),
    steps,
    isJoinedNetwork: true,
    selfVouched: true,
    trustSaved: true,
    ownerTrust: 'ok',
    posture: peer.info.posture,
  });
  if (await founded(peer, code, me)) throw networkVerbError('join-founder-cannot-join');
  if (await holds(peer, code))
    return answer('already-joined', 'already-member', ['admitting', 'syncing', 'done']);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const joined = await Promise.race([
    peer.cadre.join(code, me, timeoutMs),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(networkVerbError('join-timeout')), timeoutMs);
    }),
  ]).finally(() => clearTimeout(timer));
  if (!joined.ok)
    throw networkVerbError(REASON.test(joined.reason) ? `join-${joined.reason}` : 'join-failed');
  peer.recents.opened(code.networkHash);
  // Upstream's owner set gains the node this device joined through: two keyholders admitted by the
  // same officer's peer read the same owner set (the release script's readbacks).
  for (const party of peer.cadre.parties()) peer.owners.add(party, null);
  if (peer.info.role === 'officer')
    await ensureUser(peer, networkHash, me, pub, secret, a.userName);
  return answer(joined.outcome, joined.admittedVia, ['admitting', 'syncing', 'verifying', 'done']);
}

/** Upstream's `PERSON_TEXT_RE`. */
const PERSON_TEXT = /^[\p{L}\p{N} .,'()&-]{1,80}$/u;

/**
 * Upstream's `ensureAuthorityUser`: an officer's device that joined a network holds a user there,
 * named by `--user-name`, with its key, as a keyholder's seat makes one on accepting. Without it the
 * device could not accept an officer invitation, whose answer names its user (2026-12-18: a second
 * officer could not be added on daemons). Written once; a device that holds a user writes nothing.
 */
async function ensureUser(
  peer: Peer,
  networkHash: string,
  me: string,
  pub: string,
  secret: Uint8Array,
  userName: string | undefined,
): Promise<void> {
  let all = await heldLog(peer);
  const net = networkByHash(all, networkHash);
  if (!net) return;
  const network = String((net.body as { id?: unknown }).id);
  const mine = (r: Rec): boolean =>
    r.concept === key(USER) &&
    (r.body as { id?: unknown }).id === me &&
    (r.body as { network?: unknown }).network === network;
  if (all.records().some(mine)) return;
  const name = userName !== undefined && PERSON_TEXT.test(userName) ? userName : 'Officer';
  const now = Date.now();
  const user = record({
    concept: key(USER),
    author: me,
    stamp: now,
    entity: `network/${network}/user/${me}`,
    body: { id: me, name, network },
  });
  const userKey = record({
    concept: key(USER_KEY),
    author: me,
    stamp: now,
    entity: `network/${network}/user/${me}/key/${pub}`,
    refs: [{ role: 'of', target: user.id }],
    body: { user: me, network, type: MEMBER_KEY, key: pub, expiration: now + KEY_LIFETIME_MS },
  });
  const signer = new Signer(me, 'person', secret);
  const own = [signer.sign(user), signer.sign(userKey)];
  for (const r of own) {
    const v = validate(r, all, {
      concepts: peer.concepts,
      directory: directoryOf(all, { id: me, key: pub }),
    });
    if (v !== 'valid') throw networkVerbError('join-user-refused');
    all = all.append(r);
  }
  for (const r of own) await peer.storage.append(r);
}

/** Peers whose authority user is made: the token opened for it once. */

/** Keys that would carry a secret inline; the keyholder verbs refuse them before anything else. */
const INLINE_SECRET_KEYS = ['share', 'shareText', 'token', 'code', 'seat', 'invitePrivate'];
const ARG_NAME = /^[A-Za-z][A-Za-z0-9]{0,40}$/;
const CONTROL = /[\u0000-\u001f\u007f]/;
const NETWORK_ARG = /^[A-Za-z0-9_-]{8,128}$/;
const ELECTION_ARG = /^[A-Za-z0-9_.:-]{1,128}$/;

type Kind = 'network' | 'election' | 'abs-path' | 'int' | 'text';
export interface Spec {
  readonly kind: Kind;
  readonly required?: boolean;
  readonly min?: number;
  readonly max?: number;
}

/** Upstream's `parseKeyholderArgs`, in its order. */
export function keyholderArgs(
  verb: string,
  args: Answer,
  spec: Readonly<Record<string, Spec>>,
): void {
  const keys = Object.keys(args);
  for (const k of keys)
    if (INLINE_SECRET_KEYS.includes(k)) throw keyholderRefusal(verb, 'inline-secret-refused');
  const approvalClass = Object.hasOwn(spec, 'tokenFile');
  for (const k of keys) {
    if (k === 'peer' || (k === 'approvalToken' && approvalClass)) continue;
    if (!Object.hasOwn(spec, k))
      throw keyholderRefusal(verb, 'bad-args', ARG_NAME.test(k) ? k : undefined);
  }
  for (const [k, e] of Object.entries(spec)) {
    const v = Object.hasOwn(args, k) ? args[k] : undefined;
    const bad = (): never => {
      throw keyholderRefusal(verb, 'bad-args', k);
    };
    if (v === undefined) {
      if (e.required === true) bad();
      continue;
    }
    switch (e.kind) {
      case 'network':
        if (typeof v !== 'string' || !NETWORK_ARG.test(v)) bad();
        break;
      case 'election':
        if (typeof v !== 'string' || !ELECTION_ARG.test(v)) bad();
        break;
      case 'abs-path':
        if (typeof v !== 'string' || !isAbsolute(v) || v.length > 4096 || v.includes('\u0000'))
          bad();
        break;
      case 'text':
        if (typeof v !== 'string' || v.length === 0 || v.length > 128 || CONTROL.test(v)) bad();
        break;
      case 'int': {
        const n =
          typeof v === 'number' && Number.isInteger(v)
            ? v
            : typeof v === 'string' && /^\d{1,12}$/.test(v)
              ? Number(v)
              : bad();
        if ((e.min !== undefined && n < e.min) || (e.max !== undefined && n > e.max)) bad();
        break;
      }
    }
  }
}

const KEYHOLDER_JOIN: Readonly<Record<string, Spec>> = {
  codeFile: { kind: 'abs-path', required: true },
  expectName: { kind: 'text', required: true },
  expectFingerprintFile: { kind: 'abs-path', required: true },
  networkHash: { kind: 'network', required: true },
  tokenFile: { kind: 'abs-path' },
  userName: { kind: 'text' },
  timeoutMs: { kind: 'int', min: 10_000, max: 900_000 },
};

async function keyholderJoin(peer: Peer, args: Answer): Promise<Answer> {
  keyholderArgs('join', args, KEYHOLDER_JOIN);
  return authorityJoin(peer, args);
}

export const OFFICER_JOIN_VERBS: Registry = { join: authorityJoin };
export const KEYHOLDER_JOIN_VERBS: Registry = { join: keyholderJoin };
