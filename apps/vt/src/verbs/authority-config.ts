/**
 * The officer's authority verbs (plan 2.1), with upstream's arguments, refusals and answers
 * (`vote-cli/src/verbs/officer/authority-verbs.ts`, `workflows/src/authority/authority-presence.ts`
 * and `authority-config.ts`, read at a8b3835):
 *
 * - the directory: `authorities` reads the pinned authorities and searches by name;
 *   `pin-authority` and `unpin-authority` keep this peer's pins, local working state (`pins.log`,
 *   append-only, as `recents.log` is), never replicated;
 * - the peers that serve the authority (`cap`): `authority-peers`, `add-authority-peer`,
 *   `remove-authority-peer`, and `served-authorities`, `serve-authority`, `unserve-authority` for
 *   this peer's own id;
 * - the polling-device whitelist (`vrg`): `polling-devices`, `add-polling-device`,
 *   `remove-polling-device`.
 *
 * A write is a signed record, or the retraction of one (`src/governance/authority-config.ts`),
 * signed with the officer's key, which the approval token unseals.
 *
 * @module
 */

import { appendFileSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import type { Rec } from '@cosys/meta';

import { AUTHORITY, key } from '../concepts';
import type { Answer } from '../ctl/protocol';
import type { Peer } from '../daemon/peer';
import { currentAdmin, officersOf } from '../governance/admin';
import {
  authorityPeers,
  deviceRecord,
  peerRecord,
  pollingDevices,
  removalRecord,
} from '../governance/authority-config';
import { Signer } from '../signing';
import { APPROVAL_ARGS, approvalOf, officerKey, write } from './admin-change';
import { assertTestParty, held, openNetwork, pickArgs } from './officer';
import { verbRefusal } from './refusals';
import { readSecretSource } from './secrets';

type Body = Readonly<Record<string, unknown>>;
const bodyOf = (r: Rec): Body => r.body as Body;

const AUTHORITY_ID8 = /^[A-Za-z0-9_-]{8}$/;
const SEARCH = /^[\p{L}\p{N} .,'()&-]{1,80}$/u;
const LABEL = /^[\p{L}\p{N} .,'()#&/-]{0,80}$/u;
const PEER_TAIL = /^[A-Za-z0-9]{8}$/;
const PEER_ID = /^[A-Za-z0-9]{16,128}$/;
const DEVICE_HASH = /^[0-9a-f]{64}$/;
/** Upstream's `getAuthoritiesByName` page. */
const PAGE = 20;

const ms = (began: number): number => Math.round(performance.now() - began);
const id8 = (id: string): string => id.slice(0, 8);
const tail8 = (s: string): string => s.slice(-8);

interface AuthorityView {
  readonly id: string;
  readonly name: string;
  readonly domainName: string | null;
}

const viewOf = (r: Rec): AuthorityView => {
  const b = bodyOf(r);
  return {
    id: String(b.id),
    name: String(b.name),
    domainName: typeof b.domain === 'string' && b.domain !== '' ? b.domain : null,
  };
};
const shown = (a: AuthorityView): Answer => ({
  id8: id8(a.id),
  name: a.name,
  domainName: a.domainName,
});

/** The authorities a network holds, by name, as upstream's search lists a page of them. */
function search(log: readonly Rec[], name: string | undefined): AuthorityView[] {
  return log
    .filter((r) => r.concept === key(AUTHORITY))
    .map(viewOf)
    .filter((a) => name === undefined || a.name.includes(name))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .slice(0, PAGE);
}

/** This peer's pins, per network: an append-only file of JSON lines, folded in order. */
type PinEvent =
  | { readonly network: string; readonly pin: AuthorityView }
  | { readonly network: string; readonly unpin: string };

const pinsPath = (peer: Peer): string => join(dirname(peer.secretsDir), 'pins.log');

function pinsOf(peer: Peer, network: string): AuthorityView[] {
  let text = '';
  try {
    text = readFileSync(pinsPath(peer), 'utf8');
  } catch {
    return [];
  }
  const pins = new Map<string, AuthorityView>();
  for (const line of text.split('\n')) {
    if (line === '') continue;
    const e = JSON.parse(line) as PinEvent;
    if (e.network !== network) continue;
    if ('pin' in e) {
      pins.delete(e.pin.id);
      pins.set(e.pin.id, e.pin);
    } else pins.delete(e.unpin);
  }
  return [...pins.values()];
}

const recordPin = (peer: Peer, e: PinEvent): void =>
  appendFileSync(pinsPath(peer), `${JSON.stringify(e)}\n`, { mode: 0o600 });

async function authorities(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  pickArgs(args, ['network', 'name']);
  assertTestParty(peer);
  const name = args['name'];
  if (name !== undefined && (typeof name !== 'string' || !SEARCH.test(name)))
    throw verbRefusal('name-invalid');
  const { log, hash } = await openNetwork(peer, args['network']);
  const found = search(log.records(), name as string | undefined);
  const held_ = new Map(search(log.records(), undefined).map((a) => [a.id, a]));
  // A pin shows the authority as the network holds it now, else as it was pinned.
  const pinned = pinsOf(peer, hash).map((p) => held_.get(p.id) ?? p);
  return {
    pinned: pinned.map(shown),
    found: found.map(shown),
    more: found.length >= PAGE,
    ms: ms(began),
  };
}

/** Upstream's `findAuthority`: the one authority, pinned or found, whose id starts with `prefix`. */
async function findAuthority(
  peer: Peer,
  network: unknown,
  prefix: unknown,
): Promise<{ hash: string; authority: AuthorityView }> {
  if (typeof prefix !== 'string' || !AUTHORITY_ID8.test(prefix))
    throw verbRefusal('authority-required');
  const { log, hash } = await openNetwork(peer, network);
  const seen = new Map<string, AuthorityView>();
  for (const a of pinsOf(peer, hash)) seen.set(a.id, a);
  for (const a of search(log.records(), undefined)) seen.set(a.id, a);
  const hits = [...seen.values()].filter((a) => a.id.slice(0, 8) === prefix);
  if (hits.length === 0) throw verbRefusal('authority-unknown');
  if (hits.length > 1) throw verbRefusal('authority-ambiguous');
  return { hash, authority: hits[0]! };
}

async function pinAuthority(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  pickArgs(args, ['network', 'authority']);
  assertTestParty(peer);
  const { hash, authority } = await findAuthority(peer, args['network'], args['authority']);
  recordPin(peer, { network: hash, pin: authority });
  return { pinned: id8(authority.id), ms: ms(began) };
}

async function unpinAuthority(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  pickArgs(args, ['network', 'authority']);
  assertTestParty(peer);
  const { hash, authority } = await findAuthority(peer, args['network'], args['authority']);
  recordPin(peer, { network: hash, unpin: authority.id });
  return { unpinned: id8(authority.id), ms: ms(began) };
}

/** The network's primary authority record, and every record this peer holds. */
async function openConfig(
  peer: Peer,
  network: unknown,
): Promise<{ authority: Rec; id: string; all: readonly Rec[]; me: string }> {
  const { log, net, me } = await openNetwork(peer, network);
  const id = String(bodyOf(net).authority);
  const authority = log.records().find((r) => r.concept === key(AUTHORITY))!;
  return { authority, id, all: (await held(peer)).records(), me };
}

type Presence = 'this-phone' | 'reachable' | 'unreachable';

/**
 * Where a listed peer stands from this daemon: its own id is `this-phone`; vt's daemons hold no
 * live connection to another authority peer, so every other one is `unreachable`.
 */
const presenceOf = (peer: Peer, id: string): Presence =>
  id === peer.info.peerId ? 'this-phone' : 'unreachable';

async function authorityPeersVerb(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  pickArgs(args, ['network']);
  assertTestParty(peer);
  const { id, all } = await openConfig(peer, args['network']);
  const ids = authorityPeers(all, id).map((r) => String(bodyOf(r).peerId));
  const presence = ids.map((p) => presenceOf(peer, p));
  return {
    peers: ids.map((p, i) => ({ peer8: tail8(p), presence: presence[i] })),
    presence:
      ids.length === 0
        ? 'none-listed'
        : presence.some((p) => p !== 'unreachable')
          ? 'present'
          : 'none-reachable',
    selfListed: presence.includes('this-phone'),
    ms: ms(began),
  };
}

/** Signs and writes one record with the officer's key, which the token unseals. */
async function signed(peer: Peer, token: string | Uint8Array, me: string, r: Rec): Promise<void> {
  const secret = officerKey(peer, token);
  try {
    await write(peer, [r], new Signer(me, 'person', secret));
  } finally {
    secret.fill(0);
  }
}

async function addAuthorityPeer(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  pickArgs(args, ['network', 'peerIdFile', ...APPROVAL_ARGS]);
  assertTestParty(peer);
  const file = args['peerIdFile'];
  if (typeof file !== 'string') throw verbRefusal('secret-path-relative');
  const peerId = readSecretSource(file).trim();
  if (!PEER_ID.test(peerId)) throw verbRefusal('peer-id-invalid');
  const token = approvalOf(args);
  const { authority, id, all, me } = await openConfig(peer, args['network']);
  if (authorityPeers(all, id).some((r) => bodyOf(r).peerId === peerId))
    throw verbRefusal('peer-duplicate');
  await signed(peer, token, me, peerRecord(authority, peerId, me, Date.now()));
  return { added: tail8(peerId), signatures: 1, ms: ms(began) };
}

async function removeAuthorityPeer(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  pickArgs(args, ['network', 'authorityPeer', ...APPROVAL_ARGS]);
  assertTestParty(peer);
  const tail = args['authorityPeer'];
  if (typeof tail !== 'string' || !PEER_TAIL.test(tail)) throw verbRefusal('peer-required');
  const token = approvalOf(args);
  const { id, all, me } = await openConfig(peer, args['network']);
  const hits = authorityPeers(all, id).filter((r) => tail8(String(bodyOf(r).peerId)) === tail);
  if (hits.length === 0) throw verbRefusal('peer-unknown');
  if (hits.length > 1) throw verbRefusal('peer-ambiguous');
  await signed(peer, token, me, removalRecord(hits[0]!, me, Date.now()));
  return { removed: tail, signatures: 1, ms: ms(began) };
}

/** Upstream's `loadServedAuthorities`: each authority where this officer holds `cap`. */
function servedRows(
  peer: Peer,
  authority: Rec,
  all: readonly Rec[],
  me: string,
): { id: string; name: string; serving: boolean }[] {
  const id = String(bodyOf(authority).id);
  const current = currentAdmin(all, id, Date.now());
  const mine = current ? officersOf(all, current).find((o) => bodyOf(o).user === me) : undefined;
  if (!(bodyOf(mine ?? authority).scopes as string[] | undefined)?.includes('cap')) return [];
  const serving = authorityPeers(all, id).some((r) => bodyOf(r).peerId === peer.info.peerId);
  return [{ id, name: String(bodyOf(authority).name), serving }];
}

async function servedAuthorities(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  pickArgs(args, ['network']);
  assertTestParty(peer);
  const { authority, all, me } = await openConfig(peer, args['network']);
  return {
    nodeStarted: true,
    authorities: servedRows(peer, authority, all, me).map((r) => ({
      id8: id8(r.id),
      name: r.name,
      serving: r.serving,
    })),
    ms: ms(began),
  };
}

const serveVerb =
  (serve: boolean) =>
  async (peer: Peer, args: Answer): Promise<Answer> => {
    const began = performance.now();
    pickArgs(args, ['network', 'authority', ...APPROVAL_ARGS]);
    assertTestParty(peer);
    const prefix = args['authority'];
    if (typeof prefix !== 'string' || !AUTHORITY_ID8.test(prefix))
      throw verbRefusal('authority-required');
    const token = approvalOf(args);
    const { authority, id, all, me } = await openConfig(peer, args['network']);
    const hits = servedRows(peer, authority, all, me).filter((r) => r.id.slice(0, 8) === prefix);
    if (hits.length === 0) throw verbRefusal('authority-not-served-here');
    const row = hits[0]!;
    if (row.serving === serve) throw verbRefusal(serve ? 'already-serving' : 'not-serving');
    const self = peer.info.peerId;
    const r = serve
      ? peerRecord(authority, self, me, Date.now())
      : removalRecord(
          authorityPeers(all, id).find((x) => bodyOf(x).peerId === self)!,
          me,
          Date.now(),
        );
    await signed(peer, token, me, r);
    return { authority8: id8(row.id), serving: serve, signatures: 1, ms: ms(began) };
  };

async function pollingDevicesVerb(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  pickArgs(args, ['network']);
  assertTestParty(peer);
  const { id, all } = await openConfig(peer, args['network']);
  return {
    devices: pollingDevices(all, id).map((r) => ({
      hash: bodyOf(r).deviceHash,
      label: bodyOf(r).label === '' ? null : bodyOf(r).label,
    })),
    ms: ms(began),
  };
}

/** Upstream's `normalizeDeviceHash` and `isValidDeviceHash`. */
function deviceHashOf(v: unknown): string {
  if (typeof v !== 'string' || !DEVICE_HASH.test(v.trim().toLowerCase()))
    throw verbRefusal('hash-invalid');
  return v.trim().toLowerCase();
}

async function addPollingDevice(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  pickArgs(args, ['network', 'hash', 'label', ...APPROVAL_ARGS]);
  assertTestParty(peer);
  const hash = deviceHashOf(args['hash']);
  const raw = args['label'];
  if (raw !== undefined && (typeof raw !== 'string' || !LABEL.test(raw)))
    throw verbRefusal('label-invalid');
  const label = typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : null;
  const token = approvalOf(args);
  const { authority, id, all, me } = await openConfig(peer, args['network']);
  if (pollingDevices(all, id).some((r) => bodyOf(r).deviceHash === hash))
    throw verbRefusal('device-duplicate');
  await signed(peer, token, me, deviceRecord(authority, hash, label, me, Date.now()));
  return { added: hash, label, signatures: 1, ms: ms(began) };
}

async function removePollingDevice(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  pickArgs(args, ['network', 'hash', ...APPROVAL_ARGS]);
  assertTestParty(peer);
  const hash = deviceHashOf(args['hash']);
  const token = approvalOf(args);
  const { id, all, me } = await openConfig(peer, args['network']);
  const entry = pollingDevices(all, id).find((r) => bodyOf(r).deviceHash === hash);
  if (!entry) throw verbRefusal('device-unknown');
  await signed(peer, token, me, removalRecord(entry, me, Date.now()));
  return { removed: hash, signatures: 1, ms: ms(began) };
}

export const AUTHORITY_CONFIG_VERBS = {
  authorities,
  'pin-authority': pinAuthority,
  'unpin-authority': unpinAuthority,
  'authority-peers': authorityPeersVerb,
  'add-authority-peer': addAuthorityPeer,
  'remove-authority-peer': removeAuthorityPeer,
  'served-authorities': servedAuthorities,
  'serve-authority': serveVerb(true),
  'unserve-authority': serveVerb(false),
  'polling-devices': pollingDevicesVerb,
  'add-polling-device': addPollingDevice,
  'remove-polling-device': removePollingDevice,
};
