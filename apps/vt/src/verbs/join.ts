/**
 * Officer `mint` and voter `join` (track 3, deviation X8): a voter join code and its use, in
 * upstream's arguments, order of checks, refusals and answers (`docs/spec/verbs.md`).
 *
 * `mint` checks both paths before anything else, then the identity and the network, mints a pass
 * on this peer (`src/cadre.ts`) and writes the code and its fingerprint once each, as 0600 files in
 * the person's `secrets` directory. `join` reads the code from such a file, checks the fingerprint
 * the person expects before the network is touched, provisions the voter's key under the token if
 * it has none, and joins through the code's members.
 *
 * @module
 */

import { unlinkSync } from 'node:fs';
import { isAbsolute } from 'node:path';

import { bytesToHex, signingPublicKey } from '@cosys/crypto';

import type { Answer } from '../ctl/protocol';
import type { Peer, Registry } from '../daemon/peer';
import { USER_KEY, key } from '../concepts';
import { managersOf } from '../election/setup';
import { userIdOf } from '../governance/found';
import {
  decodeJoinCode,
  digestOf,
  encodeJoinCode,
  fingerprintOf,
  foundingOf,
  type JoinCode,
} from '../governance/join-code';
import { readPrivate, SecretFileRefused, secretTarget, writeSecret } from '../secret-files';
import { TokenRefused } from '../vault';
import { held, networkByHash } from './officer';
import { tokenForm } from './registration-policy';
import { Refusal, networkVerbError, tokenRefused } from './refusals';

type Body = Readonly<Record<string, unknown>>;

const NETWORK_HASH = /^[0-9a-f]{32}$/;
const PRODUCTION_PARTY = 'votetorrent';

/** Upstream's voter `VerbRefusal`. */
export const voterRefusal = (code: string): Refusal =>
  new Refusal('VerbRefusal', code, `voter verb refused (${code})`);

const secretPath = (path: string): string => {
  try {
    return secretTarget(path);
  } catch (e) {
    if (e instanceof SecretFileRefused) throw networkVerbError(e.code);
    throw e;
  }
};

/** Upstream's `checkArgs` for `mint`: only these keys, each a string. */
function mintArgs(args: Answer): Record<'networkHash' | 'codeFile' | 'fingerprintFile', string> {
  const allowed = ['networkHash', 'codeFile', 'fingerprintFile'];
  if (Object.keys(args).some((k) => !allowed.includes(k))) throw networkVerbError('unknown-arg');
  for (const k of allowed) if (typeof args[k] !== 'string') throw networkVerbError('bad-arg', k);
  return args as Record<'networkHash' | 'codeFile' | 'fingerprintFile', string>;
}

async function mint(peer: Peer, args: Answer): Promise<Answer> {
  const a = mintArgs(args);
  if (!NETWORK_HASH.test(a.networkHash)) throw networkVerbError('bad-network-hash');
  const codeFile = secretPath(a.codeFile);
  const fingerprintFile = secretPath(a.fingerprintFile);
  if (codeFile === fingerprintFile) throw networkVerbError('secret-path-same');
  const pub = peer.vault.publicKey();
  if (pub === null) throw networkVerbError('identity-absent');
  if (!peer.recentNetworks.includes(a.networkHash)) throw networkVerbError('network-unknown');
  const log = await held(peer);
  const net = networkByHash(log, a.networkHash);
  if (!net) throw networkVerbError('network-not-open');
  peer.recents.opened(a.networkHash);
  const network = String((net.body as Body).id);
  const founding = foundingOf(log.records(), network);
  const me = userIdOf(pub);
  // The founding officer mints, as upstream's; so does any `vrg` officer of the network's
  // authority, admitting voters on its own peer and taking their intake (deviation X13: one
  // officer serialised every join). The code names the network's founder either way, whose key
  // the joiner checks the founding records against.
  const founder = founding[0]?.author;
  const authority = String((net.body as Body).authority);
  const vrg = managersOf(log, authority, Date.now(), 'vrg')?.officers ?? [];
  if (founder !== me && !vrg.includes(me)) throw networkVerbError('not-founding-officer');
  const founderKey =
    founder === me
      ? pub
      : String(
          (
            log
              .records()
              .find((r) => r.concept === key(USER_KEY) && (r.body as Body).user === founder)
              ?.body as Body | undefined
          )?.key ?? '',
        );
  if (founder === undefined || founderKey === '') throw networkVerbError('not-founding-officer');
  // A peer with no address another can reach it at cannot be a code's member.
  if (peer.relays.length === 0) throw networkVerbError('not-reachable');
  const members = peer.relays.map((r) => `${r}/p2p-circuit/p2p/${peer.info.peerId}`);
  const pass = peer.cadre.mint(a.networkHash);
  const digest = digestOf(founding);
  const name = String((net.body as Body).name);
  const code: JoinCode = {
    v: 2,
    network,
    networkHash: a.networkHash,
    name,
    digest,
    founder: { user: founder, key: founderKey },
    invitation: pass,
    members,
  };
  const text = encodeJoinCode(code);
  const fingerprint = fingerprintOf(digest);
  const decoded = decodeJoinCode(text);
  if (!decoded.ok) throw networkVerbError('own-code-undecodable');
  try {
    writeSecret(codeFile, text);
    try {
      writeSecret(fingerprintFile, fingerprint);
    } catch (e) {
      try {
        unlinkSync(codeFile);
      } catch {
        // best effort: the refusal is what the caller sees
      }
      throw e;
    }
  } catch (e) {
    if (e instanceof SecretFileRefused) throw networkVerbError(e.code);
    throw e;
  }
  return {
    codeFile,
    fingerprintFile,
    v: decoded.code.v,
    chars: text.length,
    members: members.length,
    memberAddrsCircuitOnly: members.length > 0 && members.every((m) => m.includes('/p2p-circuit')),
    expiresAtPresent: true,
    fingerprintEqual: decoded.fingerprint === fingerprint,
    networkName8: name.slice(0, 8),
  };
}

export const JOIN_TIMEOUT_MIN_MS = 10_000;
export const JOIN_TIMEOUT_MAX_MS = 900_000;
export const JOIN_TIMEOUT_DEFAULT_MS = 420_000;
export const ADMISSION_TIMEOUT_MIN_MS = 1_000;
export const ADMISSION_TIMEOUT_MAX_MS = 120_000;
export const CODE_FILE_MAX_BYTES = 16_384;

const JOIN_ARGS = ['codeFile', 'expectFingerprintFile', 'timeoutMs', 'admissionTimeoutMs', 'audit'];
const APPROVAL_ARGS = ['tokenFile', 'approvalToken'];
const REASON = /^[a-z0-9-]{1,40}$/;

function bounded(v: unknown, min: number, max: number, fallback: number): number {
  if (v === undefined) return fallback;
  if (typeof v !== 'string' || !/^\d{1,7}$/.test(v)) throw voterRefusal('bad-arg');
  const n = Number(v);
  if (n < min || n > max) throw voterRefusal('bad-arg');
  return n;
}

/** Upstream's `readCodeFile`: a 0600 file of this user's, by absolute path. */
export function readCodeFile(path: unknown): string {
  if (typeof path !== 'string' || path.length === 0 || !isAbsolute(path))
    throw voterRefusal('code-file-required');
  const got = readPrivate(path, CODE_FILE_MAX_BYTES);
  if (got === null) throw voterRefusal('code-file-missing');
  if (typeof got === 'object') {
    const code = { mode: 'mode', owner: 'owner', 'not-file': 'not-file', 'too-large': 'size' };
    throw voterRefusal(`code-file-${code[got.fault]}`);
  }
  return got;
}

/** The voter's held networks: whether this one is held, with the founding the code names. */
async function holds(peer: Peer, code: JoinCode): Promise<boolean> {
  if (!peer.recentNetworks.includes(code.networkHash)) return false;
  const founding = foundingOf(await peer.storage.log(), code.network);
  return founding.length > 0 && digestOf(founding) === code.digest;
}

async function join(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  for (const [k, v] of Object.entries(args)) {
    if (![...JOIN_ARGS, ...APPROVAL_ARGS].includes(k)) throw voterRefusal('bad-arg');
    if (typeof v !== 'string' && typeof v !== 'boolean') throw voterRefusal('bad-arg');
  }
  const party = peer.info.party.trim();
  if (party === '') throw voterRefusal('party-missing');
  if (party.toLowerCase() === PRODUCTION_PARTY) throw voterRefusal('production-party');
  const timeoutMs = bounded(
    args.timeoutMs,
    JOIN_TIMEOUT_MIN_MS,
    JOIN_TIMEOUT_MAX_MS,
    JOIN_TIMEOUT_DEFAULT_MS,
  );
  const admissionMs =
    args.admissionTimeoutMs === undefined
      ? timeoutMs
      : bounded(args.admissionTimeoutMs, ADMISSION_TIMEOUT_MIN_MS, ADMISSION_TIMEOUT_MAX_MS, 0);
  const decoded = decodeJoinCode(readCodeFile(args.codeFile));
  if (!decoded.ok) throw voterRefusal('code-malformed');
  let fingerprintMatch = false;
  if (args.expectFingerprintFile !== undefined) {
    if (readCodeFile(args.expectFingerprintFile) !== decoded.fingerprint)
      throw voterRefusal('preview-mismatch');
    fingerprintMatch = true;
  }
  {
    let pub = peer.vault.publicKey();
    if (pub === null) {
      const tokenFile = tokenForm(args);
      try {
        const { secret } = peer.vault.key(tokenFile);
        pub = bytesToHex(signingPublicKey(secret));
        secret.fill(0);
      } catch (e) {
        if (e instanceof TokenRefused) throw tokenRefused(e.operation);
        throw e;
      }
    }
    const code = decoded.code;
    const answer = (outcome: string, admittedVia: string, steps: number): Answer => ({
      joined: true,
      networkHash: code.networkHash,
      outcome,
      admittedVia,
      fingerprintMatch,
      steps,
      ms: Math.round(performance.now() - began),
    });
    // An auditor asks for every shared record, other registrants' paperwork included (ADR-0010,
    // interest sets), so a held network is asked for again.
    const audit = args.audit === true || args.audit === 'true';
    if (!audit && (await holds(peer, code))) return answer('already-joined', 'already-member', 3);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const joined = await Promise.race([
      peer.cadre.join(code, userIdOf(pub), Math.min(admissionMs, timeoutMs), { audit }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(voterRefusal('join-timeout')), timeoutMs);
      }),
    ]).finally(() => clearTimeout(timer));
    if (!joined.ok)
      throw voterRefusal(REASON.test(joined.reason) ? `join-${joined.reason}` : 'join-failed');
    peer.recents.opened(code.networkHash);
    return answer(joined.outcome, joined.admittedVia, 4);
  }
}

export const MINT_VERBS: Registry = { mint };
export const VOTER_JOIN_VERBS: Registry = { join };
