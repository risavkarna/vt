/**
 * An in-process world of parties, for scripts and tests: officers, voters and TSAs, each with its own
 * storage box and courier box (ADR-0010 §1), and each voter with a private device for drafts
 * (ADR-0005).
 *
 * A party writes a shared record to its own store and sends it to every other party: by hand when
 * the other is online, into its mailbox when it is not. `settle` is the internal step: every party
 * takes what was handed to it and empties its mailbox. A party checks each record that arrives
 * against the shared registry (ADR-0002); one the registry refuses, or one that differs from a record
 * the party already holds under its id, is quarantined with the reason, kept and read by no view.
 * The pool is ephemeral: final votes wait in memory, never in a store (law B5), until pools form from
 * all of them at once.
 *
 * The boxes are main's (`src/boxes/`): `memoryStorage` unless a test or `--store` names another,
 * and one `MemoryHub` the parties meet at. A courier address is 8 to 128 letters and digits, so each
 * party's address is derived from its name; records name the party, never the address.
 *
 * @module
 */

import { PenLog, type Rec } from '@cosys/meta';

import { MemoryHub, type CourierBox } from './boxes/courier';
import { memoryStorage, type StorageBox } from './boxes/storage';
import { sharedRegistry } from './concepts';
import type { ElectionBody } from './election/election';
import type { FinalBody } from './election/vote';
import { VoterDevice } from './election/vote';
import { sha256 } from './records';

export type Role = 'officer' | 'voter' | 'tsa';

export interface Party {
  readonly name: string;
  readonly role: Role;
  readonly store: StorageBox;
  readonly courier: CourierBox;
}

/** Makes a party's store. `clock` is the world's time, for the quarantine's `at`. */
export type StorageFor = (party: string, clock: () => number) => StorageBox;

/** The courier address of a party: its name hashed, as the courier takes only letters and digits. */
export const addressOf = (name: string): string => sha256(`vt-world:${name}`).slice(0, 32);

export class World {
  readonly hub = new MemoryHub();
  private readonly parties = new Map<string, Party>();
  /** What each party was handed while online and has not yet taken. */
  private readonly handed = new Map<string, Rec[]>();
  private readonly devices = new Map<string, VoterDevice>();
  private readonly registry = sharedRegistry();
  /** Final votes handed to the pool, by election. Ephemeral: never written to a store. */
  readonly pool = new Map<string, Rec<FinalBody>[]>();
  /** The world's time: the stamp the next record gets unless a step names one. */
  now = 0;

  constructor(
    parties: readonly { readonly name: string; readonly role: Role }[],
    storage: StorageFor = (_party, clock) => memoryStorage(clock),
  ) {
    for (const p of parties) {
      if (this.parties.has(p.name)) throw new Error(`party ${p.name} named twice`);
      const handed: Rec[] = [];
      this.handed.set(p.name, handed);
      this.parties.set(p.name, {
        ...p,
        store: storage(p.name, () => this.now),
        courier: this.hub.join(addressOf(p.name), (r) => void handed.push(r)),
      });
    }
  }

  party(name: string, role?: Role): Party {
    const p = this.parties.get(name);
    if (!p) throw new Error(`no party ${name}`);
    if (role && p.role !== role) throw new Error(`${name} is not a ${role}`);
    return p;
  }

  names(role?: Role): string[] {
    return [...this.parties.values()].filter((p) => !role || p.role === role).map((p) => p.name);
  }

  /** Writes a shared record: to the author's own store, then to every other party. */
  async publish(author: string, r: Rec): Promise<void> {
    const p = this.party(author);
    const reason = this.registry.refusal(r);
    if (reason !== null) throw new Error(`refused: ${reason}`);
    const out = await p.store.append(r);
    if (typeof out === 'object') throw new Error(`refused: another record holds id ${r.id}`);
    for (const other of this.parties.keys()) {
      if (other === author) continue;
      const to = addressOf(other);
      if ((await p.courier.send(to, r)) === 'unreachable') {
        const left = await p.courier.deposit(to, r);
        if (left !== 'deposited') throw new Error(`refused: ${other}'s mailbox is full`);
      }
    }
  }

  /** The internal step: every party takes what was handed to it and empties its mailbox. */
  async settle(): Promise<void> {
    for (const p of this.parties.values()) {
      const handed = this.handed.get(p.name) ?? [];
      const arrived = [...handed.splice(0), ...(await p.courier.collect())];
      for (const r of arrived) await this.arrive(p, r);
    }
  }

  /** A record reaches a party: checked, then appended or set aside with the reason. */
  private async arrive(p: Party, r: Rec): Promise<void> {
    const reason = this.registry.refusal(r);
    if (reason !== null) return p.store.quarantine(r, reason);
    const out = await p.store.append(r);
    if (typeof out === 'object') await p.store.quarantine(r, `another record holds id ${r.id}`);
  }

  async log(name: string): Promise<PenLog> {
    return PenLog.of(await this.party(name).store.log());
  }

  /** A voter's device for an election, made on first use. */
  device(voter: string, election: ElectionBody, electionId: string): VoterDevice {
    this.party(voter, 'voter');
    const k = `${voter}\u0000${electionId}`;
    let d = this.devices.get(k);
    if (!d) {
      d = new VoterDevice(voter, election, electionId);
      this.devices.set(k, d);
    }
    return d;
  }
}
