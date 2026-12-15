/**
 * An authority's configuration (plan 2.1): the peers that serve it and the polling devices it
 * whitelists, as upstream's `AuthorityConfigEngine` keeps them in `AuthorityPeer` (signed under
 * `cap`) and `PollingDevice` (signed under `vrg`).
 *
 * Upstream inserts a row to add and deletes it to remove. vt keeps neither: an addition is a record
 * signed by an officer holding the scope, and a removal is a `RETRACTION` of it by such an officer.
 * What stands is a fold: each entry's latest record by stamp, then id, counts, so an entry removed
 * and added again stands again, and the order records arrive in never changes it.
 *
 * @module
 */

import { targets, type Rec } from '@cosys/meta';

import { AUTHORITY_PEER, POLLING_DEVICE, RETRACTION, key } from '../concepts';
import { record } from '../records';

type Body = Readonly<Record<string, unknown>>;
const bodyOf = (r: Rec): Body => r.body as Body;

/** The scope each kind of entry is signed under, as upstream's engine signs it. */
export const CAP = 'cap';
export const VRG = 'vrg';

export const peerEntity = (authority: string, peerId: string): string =>
  `authority/${authority}/peer/${peerId}`;
export const deviceEntity = (authority: string, hash: string): string =>
  `authority/${authority}/polling-device/${hash}`;

/** An authority peer, as `add-authority-peer` and `serve-authority` write it. */
export function peerRecord(authority: Rec, peerId: string, by: string, at: number): Rec {
  const id = String(bodyOf(authority).id);
  return record({
    concept: key(AUTHORITY_PEER),
    author: by,
    stamp: at,
    entity: peerEntity(id, peerId),
    refs: [{ role: 'of', target: authority.id }],
    body: { authority: id, peerId },
  });
}

/** A polling device, as `add-polling-device` writes it; no label is `''`, since no record signs a null. */
export function deviceRecord(
  authority: Rec,
  hash: string,
  label: string | null,
  by: string,
  at: number,
): Rec {
  const id = String(bodyOf(authority).id);
  return record({
    concept: key(POLLING_DEVICE),
    author: by,
    stamp: at,
    entity: deviceEntity(id, hash),
    refs: [{ role: 'of', target: authority.id }],
    body: { authority: id, deviceHash: hash, label: label ?? '' },
  });
}

/** The removal of an entry: a retraction of the record that added it. */
export function removalRecord(entry: Rec, by: string, at: number): Rec {
  return record({
    concept: key(RETRACTION),
    author: by,
    stamp: Math.max(at, entry.stamp),
    entity: `${entry.entity}/retraction`,
    refs: [{ role: 'retracts', target: entry.id }],
    body: {},
  });
}

const later = (a: Rec, b: Rec): boolean =>
  a.stamp > b.stamp || (a.stamp === b.stamp && a.id > b.id);

/** The entries of one kind that stand for an authority: each entity's latest record, if an addition. */
function standing(records: readonly Rec[], concept: string, authority: string): Rec[] {
  const added = records.filter((r) => r.concept === concept && bodyOf(r).authority === authority);
  const ids = new Map(added.map((r) => [r.id, r]));
  const latest = new Map<string, Rec>();
  const see = (entity: string, r: Rec): void => {
    const was = latest.get(entity);
    if (!was || later(r, was)) latest.set(entity, r);
  };
  for (const r of added) see(r.entity, r);
  for (const r of records) {
    if (r.concept !== key(RETRACTION)) continue;
    const t = ids.get(targets(r, 'retracts')[0] ?? '');
    if (t) see(t.entity, r);
  }
  return [...latest.values()].filter((r) => r.concept === concept);
}

/** The authority's peers, by peer id, as upstream's primary key orders them. */
export const authorityPeers = (records: readonly Rec[], authority: string): Rec[] =>
  standing(records, key(AUTHORITY_PEER), authority).sort((a, b) =>
    String(bodyOf(a).peerId) < String(bodyOf(b).peerId) ? -1 : 1,
  );

/** The authority's polling devices, by hash. */
export const pollingDevices = (records: readonly Rec[], authority: string): Rec[] =>
  standing(records, key(POLLING_DEVICE), authority).sort((a, b) =>
    String(bodyOf(a).deviceHash) < String(bodyOf(b).deviceHash) ? -1 : 1,
  );
