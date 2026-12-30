/**
 * The officer verbs of plan 2.1's first slice: `found`, `authority-id`, `network` and `admin`, with
 * upstream's arguments, refusals and answers (`spec/verbs.md`).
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
import { PenLog, canonical, targets, type Rec } from '@cosys/meta';

import {
  ASSOCIATION,
  ADMIN,
  ADMIN_CANCELLATION,
  ADMIN_PROPOSAL,
  AUTHORITY,
  COSIGN,
  ELECTION_PROPOSAL,
  ELECTION_WITNESS,
  INVITATION,
  INVITATION_ANSWER,
  INVITATION_CANCELLATION,
  NETWORK,
  OFFICER,
  SIGNING_SESSION,
  USER,
  USER_KEY,
  RETRACTION,
  key,
} from '../concepts';
import type { Answer } from '../ctl/protocol';
import type { Peer, Registry } from '../daemon/peer';
import {
  RAD,
  currentAdmin,
  holdersOf,
  officersOf,
  pendingChange,
  thresholdsOf,
  type RosterEntry,
} from '../governance/admin';
import { BlockIndex } from '../election/block-index';
import { found as founding, userIdOf } from '../governance/found';
import { acceptedInvitees, inviteeOf, type Invitee } from '../governance/invite';
import { Directory, Signer } from '../signing';
import { canonicalOf, h16 } from '../conversion/network';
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

/** Each daemon's held log, and the reader of what its store adds. */
const heldLogs = new WeakMap<
  Peer,
  { first: Promise<PenLog>; log: PenLog | null; feed: () => readonly Rec[] }
>();

/** The log built from each array a store handed out, so reads between two writes build it once. */
const logs = new WeakMap<readonly Rec[], PenLog>();

/**
 * The peer's log. A store that hands out the same array until it next appends (the SQLite box) has
 * its log built once per write, not once per read; any other store's array is built each time.
 */
export async function held(peer: Peer): Promise<PenLog> {
  if (peer.tap) {
    // A daemon's peer: one log, advanced by what the store added since the last read. The records
    // go beside the log held before (`PenLog`'s base), so a read after a write does not copy the
    // whole log (2026-12-18).
    let kept = heldLogs.get(peer);
    if (!kept) {
      // The feed starts before the store is read: a record added between is in both, taken once.
      const feed = peer.tap();
      kept = { first: peer.storage.log().then((rs) => PenLog.of(rs)), log: null, feed };
      heldLogs.set(peer, kept);
    }
    if (kept.log === null) {
      const first = await kept.first;
      kept.log ??= first;
    }
    // Nothing awaits from here on, so two reads never advance the same log twice.
    kept.log = kept.log.appendAll(kept.feed());
    return kept.log;
  }
  const records = await peer.storage.log();
  let log = logs.get(records);
  if (!log) {
    log = PenLog.of(records);
    logs.set(records, log);
  }
  return log;
}

/** Each daemon's index of which blocks count, and the reader of what its store adds. */
const blockIndexes = new WeakMap<
  Peer,
  { index: Promise<BlockIndex>; feed: () => readonly Rec[] }
>();

/**
 * Which blocks count over what this peer holds, advanced by what its store added since the last
 * read, so a read costs what is new and not the votes already held.
 */
export async function blockIndexOf(peer: Peer): Promise<BlockIndex> {
  if (!peer.tap) return new BlockIndex().add(await peer.storage.log());
  let kept = blockIndexes.get(peer);
  if (!kept) {
    // As in `held`: the feed starts first, and a record in both is taken once.
    const feed = peer.tap();
    kept = { index: peer.storage.log().then((rs) => new BlockIndex().add(rs)), feed };
    blockIndexes.set(peer, kept);
  }
  const index = await kept.index;
  return index.add(kept.feed());
}

/** Each daemon's door log: one editable log fed by what its store adds. */
const doorLogs = new WeakMap<Peer, { log: Promise<PenLog>; feed: () => readonly Rec[] }>();

/**
 * An editable log of what the store holds, for a door a verb runs (`peer-sync`'s): the door
 * appends to it only what the store took, as the arrival door does with its own. On a daemon whose
 * store says what it adds (`Peer.tap`) it is one log kept across calls; otherwise the store is read
 * into a new one (2026-12-18: the copy was a whole-log pass on every sync).
 */
export async function doorLog(peer: Peer): Promise<PenLog> {
  if (!peer.tap) return PenLog.editable(await peer.storage.log());
  let kept = doorLogs.get(peer);
  if (!kept) {
    // The feed starts before the store is read: a record added between is in both, taken once.
    const feed = peer.tap();
    kept = { log: peer.storage.log().then((rs) => PenLog.editable(rs)), feed };
    doorLogs.set(peer, kept);
  }
  const log = await kept.log;
  return log.appendAll(kept.feed());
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
  // By concept, in the log's order: an officer reads this for every sweep of votes to stamp, and a
  // pass over the whole log cost more the more voters had registered and voted (2026-12-30).
  const naming = [USER_KEY, ELECTION_WITNESS, INVITATION]
    .flatMap((c) => log.ofConcept(key(c)))
    .sort(canonical);
  for (const r of naming) {
    if (r.concept === key(USER_KEY)) add(String(bodyOf(r).user), String(bodyOf(r).key));
    // A TSA an officer declared for an election signs its stamps with the key declared (X3).
    if (r.concept === key(ELECTION_WITNESS)) add(String(bodyOf(r).tsa), String(bodyOf(r).key));
    // Whoever holds an invitation's key may answer it.
    if (r.concept === key(INVITATION)) {
      const k = String(bodyOf(r).inviteKey);
      add(inviteeOf(k), k);
    }
  }
  return dir;
}

/**
 * `directoryOf` with the device key of every association held, a removed one's too (`signsFor`), under the user id the key names: how a
 * voter's device signs a vote block and its consent to it (track 5). Only those records are checked
 * against it; anything else a device writes still reaches the officer through peer-sync.
 */
export function deviceDirectoryOf(log: PenLog): Directory {
  const dir = directoryOf(log);
  for (const a of log.ofConcept(key(ASSOCIATION)))
    try {
      const deviceKey = String(bodyOf(a).deviceKey);
      dir.add(userIdOf(deviceKey), deviceKey, 'person');
    } catch {
      // a name already held keeps its key
    }
  return dir;
}

/** The latest record of a network, by its hash. */
export function networkByHash(log: PenLog, hash: string): Rec | undefined {
  return log
    .ofConcept(key(NETWORK))
    .filter((r) => h16(String(bodyOf(r).id)) === hash)
    .sort((a, b) => b.stamp - a.stamp)[0];
}

/** The records of one network: its own, its primary authority's, its users' and its elections'. */
export function networkLog(log: PenLog, net: Rec): PenLog {
  const n = bodyOf(net);
  const authority = n.authority;
  const sessions = new Set(
    log
      .ofConcept(key(SIGNING_SESSION))
      .filter((r) => bodyOf(r).authority === authority)
      .map((r) => r.id),
  );
  const kept = log.records().filter((r) => {
    const b = bodyOf(r);
    switch (r.concept) {
      case key(NETWORK):
        return b.id === n.id;
      case key(AUTHORITY):
        return b.id === authority;
      case key(ADMIN):
      case key(OFFICER):
      case key(ADMIN_PROPOSAL):
      case key(SIGNING_SESSION):
      case key(ADMIN_CANCELLATION):
      case key(INVITATION):
      case key(INVITATION_ANSWER):
      case key(INVITATION_CANCELLATION):
        return b.authority === authority;
      case key(COSIGN):
        return targets(r, 'cosigns').some((s) => sessions.has(s));
      case key(USER):
      case key(USER_KEY):
        return b.network === n.id;
      case key(ELECTION_PROPOSAL):
        return b.authority === authority;
      default:
        return false;
    }
  });
  // A retraction belongs where what it retracts does (a revoked key, a removed entry).
  const ids = new Set(kept.map((r) => r.id));
  return PenLog.of(
    log
      .records()
      .filter(
        (r) =>
          ids.has(r.id) ||
          (r.concept === key(RETRACTION) && targets(r, 'retracts').some((t) => ids.has(t))),
      ),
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
  const count = networkLog(log, net).ofConcept(key(AUTHORITY)).length;
  return { networkHash8: hash.slice(0, 8), authorityId8: authority.slice(0, 8), count };
}

/** Upstream's `pickArgs`: every key allow-listed, or `bad-arg`. */
export function pickArgs(args: Answer, allowed: readonly string[]): void {
  if (Object.keys(args).some((k) => !allowed.includes(k))) throw verbRefusal('bad-arg');
}

/** Upstream's `assertTestParty`: the officer verbs serve a test party only. */
export function assertTestParty(peer: Peer): void {
  if (peer.info.party.trim() === '') throw verbRefusal('party-missing');
  if (peer.info.party.trim().toLowerCase() === PRODUCTION_PARTY)
    throw verbRefusal('production-party');
}

export interface OpenNetwork {
  readonly log: PenLog;
  readonly net: Rec;
  readonly hash: string;
  readonly me: string;
}

/** `pickArgs` to `network` alone, the party check, then upstream's `openOfficerNetwork`. */
export async function openOfficerNetwork(peer: Peer, args: Answer): Promise<OpenNetwork> {
  pickArgs(args, ['network']);
  assertTestParty(peer);
  return openNetwork(peer, args['network']);
}

/** Upstream's `openOfficerNetwork`: the records of the network a hash names. */
export async function openNetwork(peer: Peer, hash: unknown): Promise<OpenNetwork> {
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
  // This officer's own proposals are private drafts until applied (deviation X9).
  const view = networkView.of([...log.records(), ...(await peer.drafts.log())]);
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

/** A pending change as `admin` shows it: upstream's roster rows in their primary key order. */
function pendingView(proposal: Rec): Answer {
  const p = bodyOf(proposal);
  return {
    effectiveAt: canonicalOf(p.effectiveAt as number),
    officers: (p.officers as RosterEntry[]).map((o) => ({
      id8: o.user.slice(0, 8),
      title: o.title,
      scopes: o.scopes,
    })),
    thresholds: thresholdsOf(p.thresholds),
  };
}

/**
 * Who accepted an officer invitation and is no officer of the current administration: those
 * `admin` lists and `propose-admin --add` may name.
 */
export function invitees(log: PenLog, authority: string, now: number): Invitee[] {
  const current = currentAdmin(log.records(), authority, now);
  const officers = new Set(
    current ? officersOf(log.records(), current).map((o) => String(bodyOf(o).user)) : [],
  );
  return acceptedInvitees(log.records(), authority, now).filter((i) => !officers.has(i.user));
}

async function admin(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const { log, net, me } = await openOfficerNetwork(peer, args);
  const authority = String(bodyOf(net).authority);
  const now = Date.now();
  const view = adminView(authority, now).of(log.records());
  if (!view) throw verbRefusal('authority-unreadable');
  const pending = pendingChange(log.records(), authority, now);
  const current = currentAdmin(log.records(), authority, now);
  const mayCancel = current !== undefined && holdersOf(log.records(), current, RAD).includes(me);
  const names = new Map(
    log.ofConcept(key(USER)).map((r) => [String(bodyOf(r).id).slice(0, 8), bodyOf(r).name]),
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
    pending: pending ? pendingView(pending.proposal) : null,
    invitees: invitees(log, authority, now).map((i) => ({ id8: i.user.slice(0, 8), name: i.name })),
    canCancel: pending !== undefined && mayCancel,
    ms: Math.round(performance.now() - began),
  };
}

export const OFFICER_VERBS: Registry = {
  found,
  'authority-id': authorityId,
  network,
  admin,
};
