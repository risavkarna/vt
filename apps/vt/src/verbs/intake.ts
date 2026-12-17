/**
 * The officer's intake verbs of track 3's second slice: `bridge-config`, `set-bridge-url`,
 * `enable-intake` and `renew-intake-key`, with upstream's arguments, refusal codes and answers
 * (`vote-cli` `bridge-verbs.ts`, `enable-intake.ts`, `user-verbs.ts` and `intake-deps.ts`, read at
 * a8b3835).
 *
 * They name the network by its hash and its primary authority by the 8 characters `authority-id`
 * reports. Upstream's intake verbs refuse in their own class (`VerbRefusal`, "intake verb refused")
 * for their own codes, and in the officer verbs' class for the codes they share with them.
 *
 * Open against upstream: an `approvalToken` given by value; a `vrg` threshold above 1, where
 * upstream proposes the URL for co-signing (`co-sign-required`), comes with administration changes;
 * a stranded intake key (`renewed`) needs a revoked signing key, which comes with them too.
 *
 * @module
 */

import { performance } from 'node:perf_hooks';

import type { PenLog, Rec } from '@cosys/meta';

import { USER, USER_ENCRYPTION_KEY, key } from '../concepts';
import type { Answer } from '../ctl/protocol';
import type { Peer, Registry } from '../daemon/peer';
import {
  currentEncryptionKey,
  intakePolicyOf,
  publishEncryptionKey,
  reviseIntakePolicy,
  validBridgeUrl,
  type EncryptionKeyBody,
} from '../election/intake';
import { managersOf } from '../election/setup';
import { userIdOf } from '../governance/found';
import { IntakeKeys } from '../intake-keys';
import { Signer, type Directory } from '../signing';
import { validate } from '../validation';
import { TokenRefused } from '../vault';
import { directoryOf, held, networkByHash, networkLog } from './officer';
import { tokenForm } from './registration-policy';
import { Refusal, networkVerbError, verbRefusal } from './refusals';

const PRODUCTION_PARTY = 'votetorrent';
const NETWORK_HASH = /^[0-9a-f]{32}$/;
const AUTHORITY_ID8 = /^[0-9a-f]{8}$/;
const REVISION = /^\d{1,9}$/;
const APPROVAL = ['tokenFile', 'approvalToken'];

/** Upstream's `IntakeVerbRefusal`: the name the officer verbs use, with its own message. */
export const intakeRefusal = (code: string, causes: readonly string[] = ['VerbRefusal']): Refusal =>
  new Refusal('VerbRefusal', code, `intake verb refused (${code})`, causes);

/** Upstream's `pickIntakeArgs`: allowed keys, each a string or a flag. */
export function pickIntake(args: Answer, allowed: readonly string[]): Answer {
  const a = Object.fromEntries(Object.entries(args).filter(([k]) => k !== 'peer'));
  for (const [k, v] of Object.entries(a))
    if (!allowed.includes(k) || (typeof v !== 'string' && typeof v !== 'boolean'))
      throw intakeRefusal('bad-arg');
  return a;
}

export function intakeParty(peer: Peer): void {
  const p = peer.info.party.trim();
  if (p === '') throw intakeRefusal('party-missing');
  if (p.toLowerCase() === PRODUCTION_PARTY) throw intakeRefusal('production-party');
}

export function requireNetwork(a: Answer): string {
  if (typeof a.network !== 'string' || a.network === '') throw intakeRefusal('network-required');
  if (!NETWORK_HASH.test(a.network)) throw networkVerbError('bad-network-hash');
  return a.network;
}

export function requireAuthority(a: Answer): string {
  if (typeof a.authority !== 'string' || a.authority === '')
    throw intakeRefusal('authority-required');
  if (!AUTHORITY_ID8.test(a.authority)) throw networkVerbError('bad-authority-id8');
  return a.authority;
}

export interface Opened {
  readonly all: PenLog;
  readonly log: PenLog;
  readonly authority: string;
}

/** Upstream's `resolvePrimaryAuthority`: a known network, whose primary authority is the one named. */
export async function resolve(peer: Peer, hash: string, id8: string): Promise<Opened> {
  if (!peer.recentNetworks.includes(hash)) throw networkVerbError('network-unknown');
  const all = await held(peer);
  const net = networkByHash(all, hash);
  if (!net) throw networkVerbError('authority-unreadable');
  const authority = String((net.body as { authority?: unknown }).authority);
  if (authority.slice(0, 8) !== id8) throw networkVerbError('authority-mismatch');
  peer.recents.opened(hash);
  // The network's own records are read only by a caller that asks: none of the ceremony's does, and
  // the pass costs the whole log on every call (2026-12-18).
  return {
    all,
    get log(): PenLog {
      return networkLog(all, net);
    },
    authority,
  };
}

/** Whether a user is an officer of the authority's administration in force, in any scope. */
export const isOfficer = (log: PenLog, authority: string, user: string, at: number): boolean =>
  (['mel', 'ceb', 'vrg'] as const).some((s) =>
    managersOf(log, authority, at, s)?.officers.includes(user),
  );

/** The token's secret for one call, as upstream's intake approval checks it; zeroed by the caller. */
export function intakeSecret(peer: Peer, a: Answer): Uint8Array {
  const tokenFile = tokenForm(a);
  if (peer.vault.publicKey() === null) throw intakeRefusal('identity-absent');
  peer.authPrompts++;
  try {
    return peer.vault.key(tokenFile).secret;
  } catch (e) {
    if (e instanceof TokenRefused)
      throw intakeRefusal('token-refused', ['VerbRefusal', 'TokenSignerError', 'KeyVaultError']);
    throw e;
  }
}

/** Signs, validates and writes records as one change: all or none. Returns them signed. */
export async function write(
  peer: Peer,
  all: PenLog,
  me: string,
  secret: Uint8Array,
  records: readonly Rec[],
  /** `directoryOf(all)`, when the caller keeps it (`ceremony-index.ts`). */
  directory?: Directory,
): Promise<readonly Rec[]> {
  const signer = new Signer(me, 'person', secret);
  const signed = records.map((r) => signer.sign(r));
  let log = all;
  const at = { concepts: peer.concepts, directory: directory ?? directoryOf(all) };
  for (const r of signed) {
    if (validate(r, log, at) !== 'valid') throw verbRefusal('intake-invalid');
    log = log.append(r);
  }
  for (const r of signed) await peer.storage.append(r);
  return signed;
}

const ms = (began: number): number => Math.round(performance.now() - began);

function bridgeBase(peer: Peer, args: Answer, extra: readonly string[]): Answer {
  const a = pickIntake(args, ['network', 'authority', ...extra]);
  intakeParty(peer);
  requireNetwork(a);
  requireAuthority(a);
  return a;
}

async function bridgeConfig(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const a = bridgeBase(peer, args, []);
  const { all, authority } = await resolve(peer, String(a.network), String(a.authority));
  const p = intakePolicyOf(all, authority);
  return { savedUrl: p.restBridgeUrl, revision: p.revision, ms: ms(began) };
}

async function setBridgeUrl(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const a = bridgeBase(peer, args, ['url', 'expectedRevision', ...APPROVAL]);
  if (typeof a.url !== 'string' || !validBridgeUrl(a.url.trim())) throw verbRefusal('url-invalid');
  if (
    a.expectedRevision !== undefined &&
    (typeof a.expectedRevision !== 'string' || !REVISION.test(a.expectedRevision))
  )
    throw verbRefusal('bad-arg');
  const url = a.url.trim();
  const secret = intakeSecret(peer, a);
  try {
    const { all, authority } = await resolve(peer, String(a.network), String(a.authority));
    const me = userIdOf(peer.vault.publicKey() ?? '');
    const now = Date.now();
    const vrg = managersOf(all, authority, now, 'vrg');
    if (!vrg || !vrg.officers.includes(me)) throw verbRefusal('bridge-not-authorized');
    const current = intakePolicyOf(all, authority);
    if (a.expectedRevision !== undefined && Number(a.expectedRevision) !== current.revision)
      throw verbRefusal('bridge-conflict');
    // Above a vrg threshold of 1 upstream proposes the URL for co-signing; not yet served.
    if (vrg.threshold > 1) throw verbRefusal('bridge-failed');
    let saved = current;
    if (current.record === undefined || url !== current.restBridgeUrl) {
      const r = reviseIntakePolicy(
        me,
        all,
        authority,
        { restBridgeUrl: url, reassociationMode: current.reassociationMode },
        now,
      );
      await write(peer, all, me, secret, [r]);
      saved = intakePolicyOf(all.append(r), authority);
    }
    return {
      outcome: 'saved',
      savedUrl: saved.restBridgeUrl,
      revision: saved.revision,
      ms: ms(began),
    };
  } finally {
    secret.fill(0);
  }
}

/** Upstream's `getOfficerEncryptionKeyStatus`, reduced to the state the verbs show. */
export function intakeState(
  keys: IntakeKeys,
  all: PenLog,
  authority: string,
  me: string,
  at: number,
): 'enabled' | 'not-enabled' {
  const local = keys.newest();
  const current = currentEncryptionKey(all, me);
  return local !== null && current?.body.key === local && isOfficer(all, authority, me, at)
    ? 'enabled'
    : 'not-enabled';
}

async function enableIntake(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const a = pickIntake(args, ['authority', 'network', ...APPROVAL]);
  intakeParty(peer);
  requireAuthority(a);
  requireNetwork(a);
  const secret = intakeSecret(peer, a);
  try {
    const { all, authority } = await resolve(peer, String(a.network), String(a.authority));
    const me = userIdOf(peer.vault.publicKey() ?? '');
    const now = Date.now();
    const keys = new IntakeKeys(peer.vault.dir);
    const before = intakeState(keys, all, authority, me, now);
    if (!isOfficer(all, authority, me, now)) throw intakeRefusal('intake-not-enabled');
    // The newest key held, or a first one; published unless it already is.
    const pub = keys.newest() ?? keys.mint();
    const published = all
      .records()
      .some(
        (r) =>
          r.concept === key(USER_ENCRYPTION_KEY) &&
          (r.body as EncryptionKeyBody).user === me &&
          (r.body as EncryptionKeyBody).key === pub,
      );
    let after = all;
    if (!published) {
      const user = all
        .records()
        .find((r) => r.concept === key(USER) && (r.body as { id?: unknown }).id === me);
      if (!user) throw intakeRefusal('identity-absent');
      const r = publishEncryptionKey(all, me, user, pub, now);
      await write(peer, all, me, secret, [r]);
      after = all.append(r);
    }
    const state = intakeState(keys, after, authority, me, now);
    if (state !== 'enabled') throw intakeRefusal('intake-not-enabled');
    return { state, changed: before !== 'enabled', ms: ms(began) };
  } finally {
    secret.fill(0);
  }
}

/** Upstream's `renewStrandedOfficerEncryptionKey`, after the officer signer's preflight. */
async function renewIntakeKey(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const a = Object.fromEntries(Object.entries(args).filter(([k]) => k !== 'peer'));
  if (Object.keys(a).some((k) => !['network', 'authority', ...APPROVAL].includes(k)))
    throw verbRefusal('bad-arg');
  const p = peer.info.party.trim();
  if (p === '') throw verbRefusal('party-missing');
  if (p.toLowerCase() === PRODUCTION_PARTY) throw verbRefusal('production-party');
  const tokenFile = tokenForm(a);
  if (peer.vault.publicKey() === null) throw verbRefusal('identity-absent');
  peer.authPrompts++;
  try {
    peer.vault.key(tokenFile).secret.fill(0);
  } catch (e) {
    if (e instanceof TokenRefused) throw verbRefusal('token-refused');
    throw e;
  }
  const renewal = await (async (): Promise<string> => {
    try {
      // Upstream opens the intake engine from the arguments; any fault there is a failed renewal.
      const network = requireNetwork(a);
      const id8 = requireAuthority(a);
      const { all } = await resolve(peer, network, id8);
      const me = userIdOf(peer.vault.publicKey() ?? '');
      const authorities = [
        ...new Set(
          all
            .records()
            .map((r) => (r.body as { authority?: unknown }).authority)
            .filter((x): x is string => typeof x === 'string'),
        ),
      ];
      if (!authorities.some((au) => isOfficer(all, au, me, Date.now()))) return 'not-an-officer';
      if (new IntakeKeys(peer.vault.dir).newest() === null) return 'no-local-key';
      // A key is stranded only when its signing key is revoked, which comes with key changes.
      return 'not-needed';
    } catch {
      return 'failed';
    }
  })();
  return { intakeRenewal: renewal, signatures: 0, ms: ms(began) };
}

export const INTAKE_VERBS: Registry = {
  'bridge-config': bridgeConfig,
  'set-bridge-url': setBridgeUrl,
  'enable-intake': enableIntake,
  'renew-intake-key': renewIntakeKey,
};
