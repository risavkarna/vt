/**
 * The courier's door into a daemon's store: the same `Door` every party of the in-process world uses
 * (plan 1.3, laws H3, C5 and H4). A record whose concept the role does not declare, or that carries a
 * role its concept does not list, is quarantined with the registry's reason. A daemon that holds no
 * network yet has no directory, and quarantines every declared record too, as `this peer is on no
 * network yet`: kept, and read by no view. Once it holds one, each arrival is checked against the
 * keys its held records name (`directoryOf`), as its own writes are; that is how replicated records
 * get in (plan 2.2, law C6).
 *
 * An officer's daemon admits what the authority's officers hold among themselves as well as the
 * shared concepts; a voter's or a keyholder's admits only the shared ones, so drafts and final votes
 * never get past it (ADR-0005, law T9).
 *
 * @module
 */

import { PenLog, type Rec, type Registry as Concepts } from '@cosys/meta';

import type { Arrival } from '../boxes/courier';
import type { StorageBox } from '../boxes/storage';
import {
  INVITATION,
  INVITATION_ANSWER,
  NETWORK,
  USER_KEY,
  VOTE_BLOCK,
  VOTE_BLOCK_VOTER,
  authorityRegistry,
  key,
  sharedRegistry,
} from '../concepts';
import type { Role } from '../ctl/protocol';
import { Door } from '../door';
import { signatureRefusal, type Directory } from '../signing';
import { deviceDirectoryOf, directoryOf } from '../verbs/officer';

/** The concepts each role's daemon admits from the courier. */
export const CONCEPTS_FOR: Readonly<Record<Role, () => Concepts>> = {
  officer: authorityRegistry,
  keyholder: sharedRegistry,
  voter: sharedRegistry,
};

type Body = Readonly<Record<string, unknown>>;
const bodyOf = (r: Rec): Body => r.body as Body;

/**
 * The users whose own first key a peer takes from an arrival: those an acceptance names, held,
 * waiting or arriving, that the invitation's key signed (the authority made that key, so it vouches
 * for the user), and those this peer admitted itself.
 */
function vouched(
  held: PenLog,
  offered: readonly Rec[],
  member: (user: string) => boolean,
): (user: string) => boolean {
  const dir = directoryOf(held);
  const named = new Set(
    [...held.records(), ...offered]
      .filter(
        (r) =>
          r.concept === key(INVITATION_ANSWER) &&
          bodyOf(r).accepted === true &&
          held.get(r.refs[0]?.target ?? '')?.concept === key(INVITATION) &&
          signatureRefusal(dir, r) === null,
      )
      .map((r) => String(bodyOf(r).user)),
  );
  return (user) => named.has(user) || member(user);
}

/**
 * What happens to each record the courier hands a daemon: one at a time, through its door. A user's
 * first key names its own user, so it is signed by a key no held record names yet; the door takes
 * it when a vouched user's key is among what arrives and what waits, and the user's other records
 * then follow it in.
 */
export function arrivalDoor(
  storage: StorageBox,
  concepts: Concepts,
  member: (user: string) => boolean = () => false,
): Arrival {
  const at: { concepts: Concepts; directory: Directory | null } = { concepts, directory: null };
  const door = new Door(storage, at);
  return async (record) => {
    const held = PenLog.of(await storage.log());
    if (!held.records().some((r) => r.concept === key(NETWORK))) at.directory = null;
    else {
      const offered = [...door.pending(), record];
      const ok = vouched(held, offered, member);
      const keys = offered.filter((r) => r.concept === key(USER_KEY) && ok(String(bodyOf(r).user)));
      const log = PenLog.of([...held.records(), ...keys]);
      // A vote block and its consents are signed by voters' devices (track 5), and a consent may
      // wait among the pending for its block.
      const vote = (r: Rec): boolean =>
        r.concept === key(VOTE_BLOCK) || r.concept === key(VOTE_BLOCK_VOTER);
      at.directory = offered.some(vote) ? deviceDirectoryOf(log) : directoryOf(log);
    }
    await door.arrive(record);
  };
}
