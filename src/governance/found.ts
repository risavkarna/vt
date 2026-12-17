/**
 * Founding a network (plan 2.1, the `found` verb): the records an officer writes, in the shapes the
 * conversion gives upstream's rows (`src/conversion/network.ts`), so vt's reads and upstream's agree (law G3).
 *
 * A founding writes, all by the founding officer: the officer as a user of the new network with
 * the officer's key, an authority, its first administration with the officer as its one officer,
 * and the network, whose primary authority it is. Upstream keeps each network in its own database,
 * so a user's name is per network; vt's user and key records name their network for the same
 * reason. The defaults are upstream's (`network-init.ts`): each of
 * the network, member and ballot scopes needs one signature, the officer holds every scope, the
 * network has no timestamp authorities, and the officer's key runs ten years of 365 days.
 *
 * Ids are upstream's kinds: the authority and the network get a random UUID and the network's hash
 * is H16 of its id. A daemon's officer is the user whose id is H16 of the officer's public key.
 *
 * @module
 */

import { randomUUID } from 'node:crypto';

import type { Rec } from '@cosys/meta';

import { ADMIN, AUTHORITY, NETWORK, OFFICER, USER, USER_KEY, key } from '../concepts';
import { record } from '../records';
import { canonicalOf, h16 } from '../conversion/network';

/** Upstream's founding thresholds: one signature for each of these scopes. */
export const FOUNDING_THRESHOLDS = [
  { policy: 'rn', threshold: 1 },
  { policy: 'mel', threshold: 1 },
  { policy: 'ceb', threshold: 1 },
] as const;
/** Every scope an officer can hold; the founder holds them all. */
export const ALL_SCOPES = ['rn', 'rad', 'vrg', 'iad', 'uai', 'ceb', 'mel', 'cap', 'ik'] as const;
/** The key type upstream writes for an officer's own key. */
export const MEMBER_KEY = 'M';

/** A user's id: H16 of the user's public key. */
export const userIdOf = (publicKey: string): string => h16(publicKey);

/** How long an officer's key runs: upstream's ten years of 365 days. */
export const KEY_LIFETIME_MS = 10 * 365 * 24 * 60 * 60 * 1000;

export interface Founding {
  readonly name: string;
  readonly authorityName: string;
  readonly domain: string;
  readonly adminName: string;
  readonly adminTitle: string;
  readonly electionType: 'o' | 'a';
  readonly relays: readonly string[];
  /** The founding officer: the user's id, and the public key that signs, as hex. */
  readonly officer: { readonly id: string; readonly key: string };
  readonly at: number;
}

export interface Founded {
  readonly records: readonly Rec[];
  readonly networkId: string;
  readonly networkHash: string;
  readonly authorityId: string;
  readonly userId: string;
}

/** The records of one founding, in the order they are written. */
export function found(
  f: Founding,
  ids = { authority: randomUUID(), network: randomUUID() },
): Founded {
  const userId = f.officer.id;
  const by = { author: userId, stamp: f.at };
  const user = record({
    ...by,
    concept: key(USER),
    entity: `network/${ids.network}/user/${userId}`,
    body: { id: userId, name: f.adminName, network: ids.network },
  });
  const userKey = record({
    ...by,
    concept: key(USER_KEY),
    entity: `network/${ids.network}/user/${userId}/key/${f.officer.key}`,
    refs: [{ role: 'of', target: user.id }],
    body: {
      user: userId,
      network: ids.network,
      type: MEMBER_KEY,
      key: f.officer.key,
      expiration: f.at + KEY_LIFETIME_MS,
    },
  });
  const authority = record({
    ...by,
    concept: key(AUTHORITY),
    entity: `authority/${ids.authority}`,
    body: { id: ids.authority, name: f.authorityName, domain: f.domain },
  });
  const admin = record({
    ...by,
    concept: key(ADMIN),
    entity: `authority/${ids.authority}/admin/${canonicalOf(f.at)}`,
    refs: [{ role: 'of', target: authority.id }],
    body: { authority: ids.authority, effectiveAt: f.at, thresholds: FOUNDING_THRESHOLDS },
  });
  const officer = record({
    ...by,
    concept: key(OFFICER),
    entity: `authority/${ids.authority}/admin/${canonicalOf(f.at)}/officer/${userId}`,
    refs: [{ role: 'of', target: admin.id }],
    body: {
      authority: ids.authority,
      admin: f.at,
      user: userId,
      title: f.adminTitle,
      scopes: ALL_SCOPES,
    },
  });
  const network = record({
    ...by,
    concept: key(NETWORK),
    entity: `network/${ids.network}`,
    refs: [{ role: 'of', target: authority.id }],
    body: {
      id: ids.network,
      authority: ids.authority,
      name: f.name,
      relays: f.relays,
      tsas: [],
      tsaNeed: 0,
      electionType: f.electionType,
    },
  });
  const records = [user, userKey, authority, admin, officer, network];
  return {
    records,
    networkId: ids.network,
    networkHash: h16(ids.network),
    authorityId: ids.authority,
    userId,
  };
}
