/**
 * The officer verbs of plan 2.1's first slice: `found`, `authority-id`, `network` and `admin`, with
 * upstream's arguments, refusals and answers (`docs/spec/verbs.md`).
 *
 * `found` writes a network's founding records (`src/governance/found.ts`) signed with the
 * officer's key, which the person's approval token unseals (`src/vault.ts`); each record is
 * validated as every replica validates it (plan 1.3) before the peer's store takes it. The reads
 * answer from vt's own records through `src/views/governance.ts`, the views law G3 holds to
 * upstream's reads. A peer keeps every network it knows in one store, where upstream keeps one
 * database each, so a read takes the records of the one network it names.
 *
 * @module
 */

import { isAbsolute } from 'node:path';

import { bytesToHex, signingPublicKey } from '@cosys/crypto';
import { PenLog, type Rec } from '@cosys/meta';

import {
  ADMIN,
  AUTHORITY,
  ELECTION_PROPOSAL,
  NETWORK,
  OFFICER,
  USER,
  USER_KEY,
  key,
} from '../concepts';
import type { Answer } from '../ctl/protocol';
import type { Peer, Registry } from '../daemon/peer';
import { found as founding, userIdOf } from '../governance/found';
import { Directory, Signer } from '../signing';
import { h16 } from '../translation/network';
import { validate } from '../validation';
import { TokenRefused } from '../vault';
import { adminView, networkView } from '../views/governance';
import { networkVerbError, tokenRefused, verbRefusal } from './refusals';

type Body = Readonly<Record<string, unknown>>;
const bodyOf = (r: Rec): Body => r.body as Body;

const NAME = /^[\p{L}\p{N}][\p{L}\p{N} ._'-]{0,63}$/u;
const AUTHORITY_NAME = /^[\p{L}\p{N}][\p{L}\p{N} ._'-]{0,79}$/u;
const DOMAIN =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const NETWORK_HASH = /^[0-9a-f]{32}$/;
/** Upstream's production party: no test peer runs as it. */
const PRODUCTION_PARTY = 'votetorrent';

const FOUND_OPTIONAL = [
  'tokenFile',
  'authorityName',
  'domain',
  'adminName',
  'adminTitle',
  'electionType',
] as const;

/** Upstream's `checkArgs`: only these keys, the required ones strings, the optional ones strings if given. */
function checkArgs(
  args: Answer,
  required: readonly string[],
  optional: readonly string[] = [],
): Record<string, string | undefined> {
  const allowed = new Set([...required, ...optional]);
  if (Object.keys(args).some((k) => !allowed.has(k))) throw networkVerbError('unknown-arg');
  const out: Record<string, string | undefined> = {};
  for (const k of [...required, ...optional]) {
    const v = args[k];
    if (v === undefined && !required.includes(k)) continue;
    if (typeof v !== 'string') throw networkVerbError('bad-arg', k);
    out[k] = v;
  }
  return out;
}

const text = (v: string | undefined, re: RegExp, arg: string, fallback: string): string => {
  if (v === undefined) return fallback;
  if (!re.test(v)) throw networkVerbError('bad-arg', arg);
  return v;
};

export async function held(peer: Peer): Promise<PenLog> {
  return PenLog.of(await peer.storage.log());
}

/** Who may sign on this peer's networks: every user key it holds, and its own officer's. */
export function directoryOf(log: PenLog, officer?: { id: string; key: string }): Directory {
  const dir = new Directory();
  const add = (name: string, k: string): void => {
    try {
      dir.add(name, k, 'person');
    } catch {
      // a second key for a name is not taken here; key changes come with the users verbs
    }
  };
  if (officer) add(officer.id, officer.key);
  for (const r of log.records())
    if (r.concept === key(USER_KEY)) add(String(bodyOf(r).user), String(bodyOf(r).key));
  return dir;
}

/** The latest record of a network, by its hash. */
function networkByHash(log: PenLog, hash: string): Rec | undefined {
  return log
    .records()
    .filter((r) => r.concept === key(NETWORK) && h16(String(bodyOf(r).id)) === hash)
    .sort((a, b) => b.stamp - a.stamp)[0];
}

/** The records of one network: its own, its primary authority's, its users' and its elections'. */
function networkLog(log: PenLog, net: Rec): PenLog {
  const n = bodyOf(net);
  const authority = n.authority;
  return PenLog.of(
    log.records().filter((r) => {
      const b = bodyOf(r);
      switch (r.concept) {
        case key(NETWORK):
          return b.id === n.id;
        case key(AUTHORITY):
          return b.id === authority;
        case key(ADMIN):
        case key(OFFICER):
          return b.authority === authority;
        case key(USER):
        case key(USER_KEY):
          return b.network === n.id;
        case key(ELECTION_PROPOSAL):
          return b.authority === authority;
        default:
          return false;
      }
    }),
  );
}

async function found(peer: Peer, args: Answer): Promise<Answer> {
  const a = checkArgs(args, ['name'], FOUND_OPTIONAL);
  if (a.electionType !== undefined && a.electionType !== 'official' && a.electionType !== 'adhoc')
    throw networkVerbError('bad-arg', 'electionType');
  const name = text(a.name, NAME, 'name', '');
  if (
    peer.relays.length === 0 ||
    peer.relays.some((r) => !r.startsWith('/') || !r.includes('/p2p/'))
  )
    throw networkVerbError('bad-arg', 'relays');
  const authorityName = text(a.authorityName, AUTHORITY_NAME, 'authorityName', `${name} Authority`);
  const domain = text(a.domain, DOMAIN, 'domain', 'authority.vt.invalid');
  const adminName = text(a.adminName, NAME, 'adminName', 'vt officer');
  const adminTitle = text(a.adminTitle, NAME, 'adminTitle', 'Chair');
  const electionType = a.electionType === 'adhoc' ? 'a' : 'o';
  if (a.tokenFile === undefined) throw networkVerbError('token-required');
  if (!isAbsolute(a.tokenFile)) throw networkVerbError('secret-path-relative');

  // Unsealing a key that is already made is a prompt, counted before the token is read.
  if (peer.vault.publicKey() !== null) peer.authPrompts++;
  let secret: Uint8Array;
  try {
    ({ secret } = peer.vault.key(a.tokenFile));
  } catch (e) {
    if (e instanceof TokenRefused) throw tokenRefused(e.operation);
    throw e;
  }
  const began = performance.now();
  try {
    const pub = bytesToHex(signingPublicKey(secret));
    const officer = { id: userIdOf(pub), key: pub };
    const f = founding({
      name,
      authorityName,
      domain,
      adminName,
      adminTitle,
      electionType,
      relays: peer.relays,
      officer,
      at: Date.now(),
    });
    const signer = new Signer(officer.id, 'person', secret);
    let log = await held(peer);
    const at = { concepts: peer.concepts, directory: directoryOf(log, officer) };
    const signed = f.records.map((r) => signer.sign(r));
    // Every record is checked before any is written, so a founding is all written or none is.
    for (const r of signed) {
      if (validate(r, log, at) !== 'valid') throw networkVerbError('network-init-invalid');
      log = log.append(r);
    }
    for (const r of signed) await peer.storage.append(r);
    peer.recents.founded(f.networkHash);
    return {
      networkHash: f.networkHash,
      networkHash8: f.networkHash.slice(0, 8),
      createMs: Math.round(performance.now() - began),
      recentHas: peer.recentNetworks.includes(f.networkHash),
      electionType,
      posture: peer.info.posture,
    };
  } finally {
    secret.fill(0);
  }
}

async function authorityId(peer: Peer, args: Answer): Promise<Answer> {
  const { networkHash: hash = '' } = checkArgs(args, ['networkHash']);
  if (!NETWORK_HASH.test(hash)) throw networkVerbError('bad-network-hash');
  if (!peer.recentNetworks.includes(hash)) throw networkVerbError('network-unknown');
  const log = await held(peer);
  const net = networkByHash(log, hash);
  if (!net) throw networkVerbError('network-not-open');
  peer.recents.opened(hash);
  const authority = String(bodyOf(net).authority);
  const count = networkLog(log, net)
    .records()
    .filter((r) => r.concept === key(AUTHORITY)).length;
  return { networkHash8: hash.slice(0, 8), authorityId8: authority.slice(0, 8), count };
}

/** Upstream's `openOfficerNetwork`, after `pickArgs` and the party check: the network's records. */
export async function openOfficerNetwork(
  peer: Peer,
  args: Answer,
): Promise<{
  readonly log: PenLog;
  readonly net: Rec;
  readonly hash: string;
  readonly me: string;
}> {
  if (Object.keys(args).some((k) => k !== 'network')) throw verbRefusal('bad-arg');
  if (peer.info.party === '') throw verbRefusal('party-missing');
  if (peer.info.party === PRODUCTION_PARTY) throw verbRefusal('production-party');
  const hash = args['network'];
  if (typeof hash !== 'string' || !NETWORK_HASH.test(hash)) throw verbRefusal('bad-network-hash');
  if (!peer.recentNetworks.includes(hash)) throw verbRefusal('network-unknown');
  const pub = peer.vault.publicKey();
  if (pub === null) throw verbRefusal('identity-absent');
  const all = await held(peer);
  const net = networkByHash(all, hash);
  if (!net) throw verbRefusal('network-not-open');
  const log = networkLog(all, net);
  if (!log.records().some((r) => r.concept === key(AUTHORITY)))
    throw verbRefusal('authority-unreadable');
  peer.recents.opened(hash);
  return { log, net, hash, me: userIdOf(pub) };
}

async function network(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const { log, net, hash } = await openOfficerNetwork(peer, args);
  const view = networkView.of(log.records());
  if (!view) throw verbRefusal('network-not-open');
  const n = bodyOf(net);
  const authority = log.records().find((r) => r.concept === key(AUTHORITY));
  return {
    name: view.name,
    imageUrl: view.imageUrl,
    relays: view.relays,
    summary: {
      id: n.id,
      hash,
      name: n.name,
      primaryAuthorityDomainName: authority ? bodyOf(authority).domain : null,
    },
    policies: view.policies,
    proposed: view.proposed,
    ms: Math.round(performance.now() - began),
  };
}

async function admin(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const { log, net, me } = await openOfficerNetwork(peer, args);
  const view = adminView(String(bodyOf(net).authority), Date.now()).of(log.records());
  if (!view) throw verbRefusal('authority-unreadable');
  const names = new Map(
    log
      .records()
      .filter((r) => r.concept === key(USER))
      .map((r) => [String(bodyOf(r).id).slice(0, 8), bodyOf(r).name]),
  );
  return {
    me8: me.slice(0, 8),
    authorityId8: view.authorityId8,
    officers: view.officers.map((o) => ({
      id8: o.id8,
      name: names.get(o.id8) ?? null,
      title: o.title,
      scopes: o.scopes,
    })),
    thresholds: view.thresholds,
    pending: null,
    invitees: [],
    canCancel: false,
    ms: Math.round(performance.now() - began),
  };
}

export const OFFICER_VERBS: Registry = {
  found,
  'authority-id': authorityId,
  network,
  admin,
};
