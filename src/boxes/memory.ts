/**
 * In-process boxes: the test doubles every other box is checked against (ADR-0010 §4), and the
 * boxes that carry vt's workflows until the SQLite, iroh and CouchDB ones exist (plan task 0.6).
 *
 * @module
 */

import { PenLog, read, readAsOf, type Rec, type View } from '@cosys/meta';

import type { CourierBox, Sent } from './courier';
import type { Appended, Arrival, Quarantined, StorageBox } from './storage';

export class MemoryStorageBox implements StorageBox {
  private held: PenLog = PenLog.empty();
  private readonly refused: Quarantined[] = [];

  constructor(private readonly arrival: Arrival = () => null) {}

  append(r: Rec): Promise<Appended> {
    const reason = this.arrival(r);
    if (reason !== null) {
      this.refused.push({ record: r, reason });
      return Promise.resolve({ kind: 'quarantined', reason });
    }
    if (this.held.has(r.id)) {
      this.held.append(r); // throws when the id holds a different record
      return Promise.resolve({ kind: 'held' });
    }
    this.held = this.held.append(r);
    return Promise.resolve({ kind: 'added' });
  }

  log(asOf?: number): Promise<PenLog> {
    return Promise.resolve(asOf === undefined ? this.held : this.held.asOf(asOf));
  }

  view<T>(v: View<T>, asOf?: number): Promise<T> {
    return Promise.resolve(asOf === undefined ? read(v, this.held) : readAsOf(v, this.held, asOf));
  }

  quarantined(): Promise<readonly Quarantined[]> {
    return Promise.resolve([...this.refused]);
  }
}

/** The parties' meeting place: who is online, what is in flight, and each party's mailbox. */
export class MemoryNetwork {
  private readonly online = new Set<string>();
  private readonly direct = new Map<string, Rec[]>();
  private readonly mailbox = new Map<string, Rec[]>();

  courier(party: string): CourierBox {
    this.online.add(party);
    return new MemoryCourier(party, this);
  }

  setOnline(party: string, on: boolean): void {
    if (on) this.online.add(party);
    else this.online.delete(party);
  }

  isOnline(party: string): boolean {
    return this.online.has(party);
  }

  /** @internal */
  deliver(to: string, r: Rec): Sent {
    const into = this.online.has(to) ? this.direct : this.mailbox;
    const list = into.get(to) ?? [];
    list.push(r);
    into.set(to, list);
    return into === this.direct ? 'direct' : 'deposited';
  }

  /** @internal */
  drain(party: string): Rec[] {
    const out = [...(this.direct.get(party) ?? []), ...(this.mailbox.get(party) ?? [])];
    this.direct.delete(party);
    this.mailbox.delete(party);
    return out;
  }

  /** Records waiting in a party's mailbox, for tests. */
  waiting(party: string): number {
    return this.mailbox.get(party)?.length ?? 0;
  }
}

class MemoryCourier implements CourierBox {
  constructor(
    readonly party: string,
    private readonly net: MemoryNetwork,
  ) {}

  send(to: string, r: Rec): Promise<Sent> {
    if (!this.net.isOnline(this.party))
      return Promise.reject(new Error(`${this.party} is offline`));
    return Promise.resolve(this.net.deliver(to, r));
  }

  collect(): Promise<readonly Rec[]> {
    if (!this.net.isOnline(this.party)) return Promise.resolve([]);
    return Promise.resolve(this.net.drain(this.party));
  }

  reachable(party: string): Promise<boolean> {
    return Promise.resolve(this.net.isOnline(this.party) && this.net.isOnline(party));
  }
}
