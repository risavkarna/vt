/**
 * The courier's door into a daemon's store (law H3): a record whose concept the role does not
 * declare, or that carries a role its concept does not list, is quarantined with the registry's
 * reason. Until records are validated on arrival (plan 1.3), a declared record is quarantined too,
 * as `unvalidated`: kept, and read by no view.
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

/** The concepts each role's daemon admits from the courier. */
export const CONCEPTS_FOR: Readonly<Record<Role, () => Concepts>> = {
  officer: authorityRegistry,
  keyholder: sharedRegistry,
  voter: sharedRegistry,
};

/** What happens to each record the courier hands a daemon. */
export const arrivalDoor =
  (storage: StorageBox, concepts: Concepts): Arrival =>
  (record) =>
    storage.quarantine(record, concepts.refusal(record) ?? 'unvalidated');
