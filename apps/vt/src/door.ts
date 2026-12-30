/**
 * The door a record enters a store by, from any source (plan 1.3, laws C5 and H4). Each record is
 * validated against what the store holds (`src/validation.ts`): a valid one is appended, a refused
 * one is quarantined with the reason, and one that names an election or a record the store does not
 * hold yet waits and is checked again each time the store takes a record, or, when it waits for one
 * record it names, once that one is held. A daemon's door keeps what
 * waits on disk before the arrival is acknowledged (`boxes/waiting.ts`), so a restart loses nothing
 * a sender believes delivered; a door that lives for one call keeps it in memory. A waiting record
 * is in no view; past `limit` of them, the next is quarantined instead. A copy of a record the store
 * already holds, the same content under the same signature, changes nothing; any other copy is
 * validated like a new record, so an unsigned or re-signed one is set aside.
 *
 * Arrivals are taken one at a time, in the order they come, so two never read the same store state
 * and both append. A set arriving together (`arriveMany`) is one turn at the door with the store
 * read once: each valid record joins the in-memory log the next one is checked against, so
 * handing a peer a log does not cost a full store read per record.
 *
 * @module
 */

import { PenError, PenLog, type Rec } from '@cosys/meta';

import type { StorageBox } from './boxes/storage';
import type { WaitingBox } from './boxes/waiting';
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

/**
 * Called before each record of a set is checked, with what the door holds so far: lets the
 * caller refresh a doorway (a directory that grows with each stored record) without reading the
 * store again.
 */
export type Prepare = ((
  held: PenLog,
  record: Rec,
  /** The record the door appended since the previous call, if any. */
  added: Rec | null,
) => void) & {
  /**
   * Told the record the door appended after its last call in a turn, as the turn ends. Without it a
   * caller that keeps its own account of the log learned of a turn's last record only by finding
   * the log one record longer than it knew, and rebuilt its account (2026-12-18).
   */
  settle?: (held: PenLog, added: Rec) => void;
};

export class Door {
  /** Waiting records, by their whole text: copies of one id that differ wait apart. */
  private readonly waiting = new Map<string, { readonly r: Rec; readonly awaits?: string }>();
  /** The arrival being taken; the next waits for it. */
  private turn: Promise<unknown> = Promise.resolve();

  constructor(
    readonly store: StorageBox,
    readonly at: Doorway,
    readonly limit = 10_000,
    /** Where waiting records are kept across restarts, if anywhere. */
    private readonly kept?: WaitingBox,
  ) {
    for (const r of kept?.load() ?? []) this.waiting.set(JSON.stringify(r), { r });
    this.resume = this.waiting.size > 0;
  }
  /** Whether records kept from an earlier run have still to be checked once. */
  private resume: boolean;

  /** A record waits no longer: the store or the quarantine holds it by now. */
  private settled(text: string): void {
    if (this.waiting.delete(text)) this.kept?.done(text);
  }

  /** A record arrives: appended, set aside with the reason, or kept waiting. */
  arrive(r: Rec, prepare?: Prepare): Promise<Verdict> {
    return this.arriveMany([r], prepare).then((v) => v[0]!);
  }

  /**
   * Records arrive together, in order: one turn at the door, the store read once, each valid
   * record added to the log the rest are checked against, and waiting records rechecked after
   * each valid arrival as one-at-a-time arrivals would recheck them.
   */
  arriveMany(
    records: readonly Rec[],
    prepare?: Prepare,
    /** An editable log the caller keeps, so the door does not read the store for it. */
    from?: PenLog,
  ): Promise<Verdict[]> {
    const next = this.turn.then(async () => {
      let held = from ?? PenLog.editable(await this.store.log());
      const out: Verdict[] = [];
      let added: Rec | null = null;
      // A run that stopped between storing a record and rechecking what waited for it left work.
      if (this.resume) {
        this.resume = false;
        const rechecked = await this.recheck(held, prepare);
        held = rechecked.held;
        added = rechecked.added;
      }
      for (const r of records) {
        prepare?.(held, r, added);
        added = null;
        const c = await this.check(r, held);
        held = c.held;
        out.push(c.verdict);
        if (c.verdict === 'valid') {
          if (c.added) added = r;
          const rechecked = await this.recheck(held, prepare, added);
          held = rechecked.held;
          added = rechecked.added;
        }
      }
      if (added !== null) prepare?.settle?.(held, added);
      return out;
    });
    this.turn = next.catch(() => undefined);
    return next;
  }

  /** The records waiting for what they name. */
  pending(): Rec[] {
    return [...this.waiting.values()].map((w) => w.r);
  }

  private async check(
    r: Rec,
    held: PenLog,
  ): Promise<{ verdict: Verdict; held: PenLog; added: boolean }> {
    const text = JSON.stringify(r);
    // A copy of a record the store holds, its content under its signature, is the same fact.
    const mine = held.get(r.id);
    if (mine && namesItsContent(r) && sigOf(r) === sigOf(mine)) {
      this.settled(text);
      return { verdict: 'valid', held, added: false };
    }
    const v = validate(r, held, this.at);
    if (v === 'valid') {
      const out = await this.store.append(r);
      if (typeof out !== 'object') {
        this.settled(text);
        let added = false;
        if (!held.get(r.id)) {
          try {
            held = held.append(r);
            added = true;
          } catch (e) {
            if (!(e instanceof PenError)) throw e;
            held = PenLog.editable(await this.store.log());
          }
        }
        return { verdict: v, held, added };
      }
      const why = `another record holds id ${r.id}`;
      await this.store.quarantine(r, why);
      this.settled(text);
      return { verdict: { refused: why }, held, added: false };
    }
    if ('pending' in v) {
      const waits = this.waiting.has(text);
      if (waits || this.waiting.size < this.limit) {
        if (!waits) this.kept?.keep(text);
        this.waiting.set(text, { r, ...(v.awaits === undefined ? {} : { awaits: v.awaits }) });
        return { verdict: v, held, added: false };
      }
      const why = `too many records wait; this one for: ${v.pending}`;
      await this.store.quarantine(r, why);
      return { verdict: { refused: why }, held, added: false };
    }
    await this.store.quarantine(r, v.refused);
    this.settled(text);
    return { verdict: v, held, added: false };
  }

  /** Checks the waiting records whose wait may be over again, against `held`, until none moves. */
  private async recheck(
    held: PenLog,
    prepare?: Prepare,
    added: Rec | null = null,
  ): Promise<{ held: PenLog; added: Rec | null }> {
    for (let moved = true; moved;) {
      moved = false;
      for (const { r, awaits } of [...this.waiting.values()]) {
        // Checking every waiting record at every arrival made taking a generation of officers, whose
        // records arrive before what they name, cost the cube of their number (2026-12-30).
        if (awaits !== undefined && !held.get(awaits)) continue;
        prepare?.(held, r, added);
        added = null;
        const c = await this.check(r, held);
        held = c.held;
        if (c.added) added = r;
        if (!(typeof c.verdict === 'object' && 'pending' in c.verdict)) moved = true;
      }
    }
    return { held, added };
  }
}
