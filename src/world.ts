/**
 * An in-process world of parties, for scripts and tests: officers, voters and TSAs, each with its own
 * storage box and courier box (ADR-0010), and each voter with a private device for drafts (ADR-0005).
 *
 * A party writes a shared record to its own store and sends it to every other party. `settle` is the
 * internal step: every party collects what reached it. The pool is ephemeral: final votes wait in
 * memory, never in a store (law B5), until pools form from all of them at once.
 *
 * @module
 */

import type { PenLog, Rec } from '@cosys/meta';

import type { CourierBox } from './boxes/courier';
import { MemoryNetwork, MemoryStorageBox } from './boxes/memory';
import type { Arrival, StorageBox } from './boxes/storage';
import { sharedRegistry } from './concepts';
import type { ElectionBody } from './election/election';
import type { FinalBody } from './election/vote';
import { VoterDevice } from './election/vote';

export type Role = 'officer' | 'voter' | 'tsa';

export interface Party {
  readonly name: string;
  readonly role: Role;
  readonly store: StorageBox;
  readonly courier: CourierBox;
}

export class World {
  readonly net = new MemoryNetwork();
  private readonly parties = new Map<string, Party>();
  private readonly devices = new Map<string, VoterDevice>();
  /** Final votes handed to the pool, by election. Ephemeral: never written to a store. */
  readonly pool = new Map<string, Rec<FinalBody>[]>();
  /** The world's time: the stamp the next record gets unless a step names one. */
  now = 0;

  /** `storage` makes each party's store; the in-process box unless a test or `--store` names another. */
  constructor(
    parties: readonly { readonly name: string; readonly role: Role }[],
    storage: (arrival: Arrival, party: string) => StorageBox = (a) => new MemoryStorageBox(a),
  ) {
    const reg = sharedRegistry();
    for (const p of parties) {
      if (this.parties.has(p.name)) throw new Error(`party ${p.name} named twice`);
      this.parties.set(p.name, {
        ...p,
        store: storage((r) => reg.refusal(r), p.name),
        courier: this.net.courier(p.name),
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
    const out = await p.store.append(r);
    if (out.kind === 'quarantined') throw new Error(`refused: ${out.reason}`);
    for (const other of this.parties.keys()) if (other !== author) await p.courier.send(other, r);
  }

  /** The internal step: every reachable party collects what reached it. */
  async settle(): Promise<void> {
    for (const p of this.parties.values())
      for (const r of await p.courier.collect()) await p.store.append(r);
  }

  async log(name: string): Promise<PenLog> {
    return this.party(name).store.log();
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
