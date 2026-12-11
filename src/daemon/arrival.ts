/**
 * The courier's door into a daemon's store: the same `Door` every party of the in-process world uses
 * (plan 1.3, laws H3, C5 and H4). A record whose concept the role does not declare, or that carries a
 * role its concept does not list, is quarantined with the registry's reason. A daemon is on no
 * network until plan 2.1 founds and joins them, so it holds no directory, and quarantines every
 * declared record too, as `this peer is on no network yet`: kept, and read by no view.
 *
 * An officer's daemon admits what the authority's officers hold among themselves as well as the
 * shared concepts; a voter's or a keyholder's admits only the shared ones, so drafts and final votes
 * never get past it (ADR-0005, law T9).
 *
 * @module
 */

import type { Registry as Concepts } from '@cosys/meta';

import type { Arrival } from '../boxes/courier';
import type { StorageBox } from '../boxes/storage';
import { authorityRegistry, sharedRegistry } from '../concepts';
import type { Role } from '../ctl/protocol';
import { Door } from '../door';

/** The concepts each role's daemon admits from the courier. */
export const CONCEPTS_FOR: Readonly<Record<Role, () => Concepts>> = {
  officer: authorityRegistry,
  keyholder: sharedRegistry,
  voter: sharedRegistry,
};

/** What happens to each record the courier hands a daemon: one at a time, through its door. */
export function arrivalDoor(storage: StorageBox, concepts: Concepts): Arrival {
  const door = new Door(storage, { concepts, directory: null });
  return async (record) => {
    await door.arrive(record);
  };
}
