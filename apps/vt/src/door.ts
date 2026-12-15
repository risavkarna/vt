/**
 * The door a record enters a store by, from any source (plan 1.3, laws C5 and H4). Each record is
 * validated against what the store holds (`src/validation.ts`): a valid one is appended, a refused
 * one is quarantined with the reason, and one that names an election or a record the store does not
 * hold yet waits in memory and is checked again each time the store takes a record. A waiting record
 * is in no view; past `limit` of them, the next is quarantined instead. A copy of a record the store
 * already holds, the same content under the same signature, changes nothing; any other copy is
 * validated like a new record, so an unsigned or re-signed one is set aside.
 *
 * Arrivals are taken one at a time, in the order they come, so two never read the same store state
 * and both append.
 *
 * @module
 */

import { PenLog, type Rec } from '@cosys/meta';

import type { StorageBox } from './boxes/storage';
import { idOf } from './records';
import { validate, type Doorway, type Verdict } from './validation';

/** Whether a record's id is the hash of its content. */
const namesItsContent = (r: Rec): boolean => {
  const { concept, author, stamp, entity, refs, body } = r;
  try {
    return idOf({ concept, author, stamp, entity, refs, body }) === r.id;
  } catch {
    return false;
  }
};

const sigOf = (r: Rec): unknown => (r as { readonly sig?: unknown }).sig;

export class Door {
  /** Waiting records, by their whole text: copies of one id that differ wait apart. */
  private readonly waiting = new Map<string, Rec>();
  /** The arrival being taken; the next waits for it. */
  private turn: Promise<unknown> = Promise.resolve();

  constructor(
    readonly store: StorageBox,
    readonly at: Doorway,
    readonly limit = 10_000,
  ) {}

  /** A record arrives: appended, set aside with the reason, or kept waiting. */
  arrive(r: Rec): Promise<Verdict> {
    const next = this.turn.then(async () => {
      const v = await this.check(r);
      if (v === 'valid') await this.recheck();
      return v;
    });
    this.turn = next.catch(() => undefined);
    return next;
  }

  /** The records waiting for what they name. */
  pending(): Rec[] {
    return [...this.waiting.values()];
  }

  private async check(r: Rec): Promise<Verdict> {
    const held = PenLog.of(await this.store.log());
    const text = JSON.stringify(r);
    // A copy of a record the store holds, its content under its signature, is the same fact.
    const mine = held.get(r.id);
    if (mine && namesItsContent(r) && sigOf(r) === sigOf(mine)) {
      this.waiting.delete(text);
      return 'valid';
    }
    const v = validate(r, held, this.at);
    if (v === 'valid') {
      this.waiting.delete(text);
      const out = await this.store.append(r);
      if (typeof out !== 'object') return v;
      const why = `another record holds id ${r.id}`;
      await this.store.quarantine(r, why);
      return { refused: why };
    }
    if ('pending' in v) {
      if (this.waiting.has(text) || this.waiting.size < this.limit) {
        this.waiting.set(text, r);
        return v;
      }
      const why = `too many records wait; this one for: ${v.pending}`;
      await this.store.quarantine(r, why);
      return { refused: why };
    }
    this.waiting.delete(text);
    await this.store.quarantine(r, v.refused);
    return v;
  }

  /** Checks the waiting records again until none moves. */
  private async recheck(): Promise<void> {
    for (let moved = true; moved;) {
      moved = false;
      for (const r of this.pending()) {
        const v = await this.check(r);
        if (!(typeof v === 'object' && 'pending' in v)) moved = true;
      }
    }
  }
}
