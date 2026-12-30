/**
 * Officers pass records on for each other (ADR-0010, amendment of 2026-12-30).
 *
 * The officers an officer's peer admitted knew only that peer, its *hub*, so every record went to
 * the hub and from there to each of them. Here the hub seats them in a tree, itself at the root and
 * each with at most `FAN_OUT` below, and tells them who sits where. Each peer then hands records only
 * to its neighbours in the tree, and a record crosses each branch once.
 *
 * A plan is a message, not a record of any concept: no store keeps it. The hub signs it with its peer
 * key, which is its courier address, and an officer takes one only from a peer it joined through. It
 * says where to send, never who may read: a peer sends to a seat only when its own log says that the
 * seat's user is an officer (`routes`). Seats are only ever added, so a longer plan is a newer one.
 * Each is written once to the peer's own directory, as a peer that starts again must still pass
 * records on to those below it.
 *
 * A neighbour that does not answer is passed over: the peer above it sends to those below it, and
 * they send to the peer above, until it answers again.
 *
 * @module
 */

import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Rec } from '@cosys/meta';

import { NotKept, PARTY, type Sent } from './boxes/courier';
import { record } from './records';
import { Directory, Signer, signatureRefusal } from './signing';

export const TREE_PLAN = 'cosys-tree-plan';
/** The most peers a peer passes records down to. */
export const FAN_OUT = 4;
const RETRY_FIRST_MS = 1_000;
const RETRY_MAX_MS = 60_000;

/** An officer's peer: its address, and the officer it is. */
export type Seat = readonly [party: string, user: string];

const parentOf = (i: number): number => Math.floor((i - 1) / FAN_OUT);

/** The places right below one, in a tree of `size` places whose root is 0. */
export function below(size: number, i: number): number[] {
  const out: number[] = [];
  for (let c = FAN_OUT * i + 1; c <= FAN_OUT * i + FAN_OUT && c < size; c++) out.push(c);
  return out;
}

/**
 * The places `me` hands records to: its neighbours, and past each that does not pass records on,
 * the next ones on that side. Past the root are the other places right below it. The rule reads the
 * same from both ends, so two peers that agree on who is away send to each other or neither does.
 */
export function reach(size: number, me: number, passes: (i: number) => boolean): number[] {
  const out: number[] = [];
  const go = (x: number, from: number): void => {
    out.push(x);
    if (passes(x)) return;
    const down = x > 0 && parentOf(x) === from;
    const next = down || x === 0 ? below(size, x).filter((c) => c !== from) : [parentOf(x)];
    for (const y of next) go(y, x);
  };
  for (const c of below(size, me)) go(c, me);
  if (me > 0) go(parentOf(me), me);
  return out;
}

export interface Routes {
  /** The officers' peers to hand records to. */
  readonly to: ReadonlySet<string>;
  /** Those another peer hands records to. */
  readonly skip: ReadonlySet<string>;
}

const seatsIn = (x: unknown): Seat[] | null =>
  Array.isArray(x) &&
  x.length > 0 &&
  x.every(
    (s: unknown) =>
      Array.isArray(s) &&
      s.length === 2 &&
      typeof s[0] === 'string' &&
      PARTY.test(s[0]) &&
      typeof s[1] === 'string' &&
      /^[0-9a-f]{32}$/.test(s[1]),
  )
    ? (x as Seat[])
    : null;

const holder = (party: string): string => `peer/${party}`;

export class OfficerTree {
  /** The seats of each plan this peer sits in, by its hub; its own under its own address. */
  private readonly plans = new Map<string, readonly Seat[]>();
  /** How many seats of its plan each officer has acknowledged, and when to try one again. */
  private readonly told = new Map<string, number>();
  private readonly retry = new Map<string, { readonly at: number; readonly wait: number }>();
  private readonly telling = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  private readonly signer: Signer;

  constructor(
    private readonly dir: string,
    private readonly me: string,
    secret: Uint8Array,
    /** Whether this peer joined through a party. */
    private readonly through: (party: string) => boolean,
  ) {
    this.signer = new Signer(holder(me), 'person', secret);
    for (const f of this.list(join(dir, 'told'))) {
      const [party = '', n] = f.split('-');
      this.told.set(party, Math.max(this.told.get(party) ?? 0, Number(n) || 0));
    }
    for (const hub of this.list(dir)) {
      if (!PARTY.test(hub)) continue;
      const last = Math.max(
        0,
        ...this.list(join(dir, hub)).map((f) => Number(f.replace('.json', '')) || 0),
      );
      try {
        const x: unknown = JSON.parse(readFileSync(join(dir, hub, `${String(last)}.json`), 'utf8'));
        const seats = seatsIn(x);
        if (seats) this.plans.set(hub, seats);
      } catch {
        // A plan that cannot be read is told again by its hub, or seated again here.
      }
    }
  }

  private list(path: string): string[] {
    try {
      return readdirSync(path);
    } catch {
      return [];
    }
  }

  private once(folder: string, name: string, text: string): void {
    mkdirSync(join(this.dir, folder), { recursive: true, mode: 0o700 });
    try {
      writeFileSync(join(this.dir, folder, name), text, { mode: 0o600, flag: 'wx' });
    } catch (e) {
      if ((e as { code?: unknown }).code !== 'EEXIST') throw e;
    }
  }

  private keep(hub: string, seats: readonly Seat[]): void {
    this.once(hub, `${String(seats.length)}.json`, `${JSON.stringify(seats)}\n`);
    this.plans.set(hub, seats);
  }

  /** Seats the officers this peer admitted that have no seat yet. */
  seat(officers: Iterable<Seat>): void {
    const held = this.plans.get(this.me) ?? [];
    const have = new Set(held.map(([p]) => p));
    const more = [...officers].filter(([p]) => p !== this.me && !have.has(p));
    if (more.length > 0) this.keep(this.me, [...held, ...more]);
  }

  /** Whether a party sits in a plan with this peer. */
  has(party: string): boolean {
    for (const [hub, seats] of this.plans)
      if (hub === party || seats.some(([p]) => p === party)) return true;
    return false;
  }

  /**
   * Who to hand records to now. `officer` says whether this peer's log holds a user as an officer,
   * `away` whether a party has stopped answering.
   */
  routes(officer: (user: string) => boolean, away: (party: string) => boolean): Routes {
    const to = new Set<string>();
    const all = new Set<string>();
    for (const [hub, seats] of this.plans) {
      const places = [hub, ...seats.map(([p]) => p)];
      const known = (i: number): boolean => i === 0 || officer(seats[i - 1]?.[1] ?? '');
      const party = (i: number): string => places[i] ?? '';
      const passes = (i: number): boolean => {
        if (!known(i) || away(party(i))) return false;
        // The hub sends past a peer that does not know yet who sits below it.
        const last = below(places.length, i).at(-1);
        return hub !== this.me || last === undefined || (this.told.get(party(i)) ?? 0) >= last;
      };
      const mine = places.indexOf(this.me);
      if (mine < 0) continue;
      for (const p of places) if (p !== this.me) all.add(p);
      for (const i of reach(places.length, mine, passes)) if (known(i)) to.add(party(i));
    }
    return { to, skip: new Set([...all].filter((p) => !to.has(p))) };
  }

  /**
   * Tells this peer's officers its plan, once someone sits below one of them. Does not wait: `done`
   * is called each time an officer has it.
   */
  tell(send: (to: string, r: Rec) => Promise<Sent>, done: () => void): void {
    const seats = this.plans.get(this.me) ?? [];
    if (this.closed || seats.length <= FAN_OUT) return;
    const now = Date.now();
    const due = seats
      .map(([p]) => p)
      .filter((p) => (this.told.get(p) ?? 0) < seats.length && !this.telling.has(p));
    if (due.length === 0) return;
    let plan: Rec | null = null;
    let next = Infinity;
    for (const party of due) {
      const at = this.retry.get(party)?.at ?? 0;
      if (at > now) {
        next = Math.min(next, at);
        continue;
      }
      plan ??= this.signer.sign(
        record({
          concept: TREE_PLAN,
          author: holder(this.me),
          stamp: now,
          entity: `tree/${this.me}`,
          body: { hub: this.me, seats },
        }),
      );
      this.telling.add(party);
      void send(party, plan)
        .catch((): Sent => 'unreachable')
        .then((sent) => {
          this.telling.delete(party);
          if (sent === 'delivered') {
            this.told.set(party, seats.length);
            // Kept, so a hub that starts again does not send to every officer until each is told.
            try {
              this.once('told', `${party}-${String(seats.length)}`, '');
            } catch {
              // Told again after the next start.
            }
            this.retry.delete(party);
            if (!this.closed) done();
            return;
          }
          const wait = Math.min(
            RETRY_MAX_MS,
            (this.retry.get(party)?.wait ?? RETRY_FIRST_MS / 2) * 2,
          );
          this.retry.set(party, { at: Date.now() + wait, wait });
          this.tell(send, done);
        });
    }
    if (next === Infinity || this.timer) return;
    this.timer = setTimeout(
      () => {
        this.timer = null;
        this.tell(send, done);
      },
      Math.max(0, next - now),
    );
    this.timer.unref?.();
  }

  /** Takes a plan, if `r` is one. One it cannot take is not acknowledged, so its hub tells it again. */
  take(r: Rec): boolean {
    if (r.concept !== TREE_PLAN) return false;
    const b = r.body as { hub?: unknown; seats?: unknown } | null;
    const hub = b?.hub;
    const seats = seatsIn(b?.seats);
    if (typeof hub !== 'string' || !PARTY.test(hub) || seats === null) return true;
    if (!this.through(hub)) throw new NotKept('tree-hub');
    const key = new Directory();
    try {
      key.add(holder(hub), hub, 'person');
    } catch {
      return true; // an address that is no key signs nothing
    }
    if (r.author !== holder(hub) || signatureRefusal(key, r) !== null) return true;
    if (seats.length > (this.plans.get(hub)?.length ?? 0)) {
      try {
        this.keep(hub, seats);
      } catch {
        throw new NotKept('tree-plan');
      }
    }
    return true;
  }

  close(): void {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
