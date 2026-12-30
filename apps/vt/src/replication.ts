/**
 * Replication between the peers of a network (plan 2.2, law C6): what one peer writes of a network's
 * shared records reaches every peer it knows on that network, and through an officer's peer, every
 * other member.
 *
 * A peer knows the parties of its networks from its cadre: an officer's peer the members it admitted,
 * a member's peer the parties it was admitted through. After each verb call and each arrival the
 * peer sends every shared record it holds and has not yet handed to a party, to that party. A record
 * counts as handed only once the courier says it was delivered, so a party that was offline gets it
 * at a later push. A peer that boots again hands its whole log again; the receiving door keeps a copy
 * of a held record as the same fact.
 *
 * Only shared records travel: an officer's authority records, drafts and final votes never leave the
 * peer through here (ADR-0005, law T9), as the shared registry does not admit them. Pushes are pen
 * only: a record once handed is never taken back, and a receiver only appends, so peers that have
 * handed each other everything hold the same shared records (CALM: the union of logs is monotone).
 *
 * @module
 */

import type { Rec, Registry as Concepts } from '@cosys/meta';

import { bundled } from './bundles';
import type { CourierBox } from './boxes/courier';
import type { StorageBox } from './boxes/storage';
import type { Cadre } from './cadre';
import { INVITATION, INVITATION_ANSWER, USER_KEY, key } from './concepts';
import { Interests, type Entitlement } from './interest';

/** How many caught-up parties each push checks in full, in turn: a safety net. */
const SWEEP = 4;
/** How many held records a push checks again for a caught-up party that receives every vote. */
const SWEEP_RECORDS = 256;
/** The first wait before a party a send did not reach is tried again, and the longest. */
const RETRY_FIRST_MS = 1_000;
const RETRY_MAX_MS = 60_000;

/** A party that receives every shared record. */
const EVERYTHING: Entitlement = {
  kind: 'officer',
  names: new Set(),
  ancestry: new Set(),
  signers: 0,
};

export class Replicator {
  /** Ids handed to each party this boot. */
  private readonly handed = new Map<string, Set<string>>();
  /**
   * Each party that holds everything it is owed, with the entitlement it held it at. A pass checks
   * it against the records new since the last pass and what its grown entitlement newly reaches
   * (2026-12-17: every pass filtered the whole log once per member, so a join cost grew with the
   * square of the network).
   */
  private readonly caughtUp = new Map<string, Entitlement>();
  /** How many of the cadre's parties this replicator has seen, in the order first seen. */
  private seen = 0;
  /** The parties the next push checks in full: new, or whose wait to be tried again is over. */
  private readonly ready = new Set<string>();
  /** The waits of parties a send did not reach, soonest first. */
  private readonly waits: Wait[] = [];
  /** Where the sweep of caught-up parties is. */
  private sweep = 0;
  /**
   * How far the sweep has read the records held, for each party owed every vote. Checking such a
   * party in full sorts every record held, which stopped an officer for longer the more voters had
   * registered and voted (2026-12-30), so each of its turns checks the next few records.
   */
  private readonly swept = new Map<string, number>();
  /** The records every caught-up party has been checked against. */
  private readonly routed = new Set<string>();
  /** Every shared record this peer holds, indexed by whose interest it is in. */
  private readonly interests = new Interests();
  private started = false;
  /** A party a send did not reach waits before it is tried again, doubling up to a minute. */
  private readonly retry = new Map<string, { readonly at: number; readonly wait: number }>();
  private turn: Promise<void> = Promise.resolve();
  /** The push set for when the soonest wait is over, and when; none once closed. */
  private timer: ReturnType<typeof setTimeout> | null = null;
  private timerAt = Infinity;
  private closed = false;

  constructor(
    private readonly storage: StorageBox,
    private readonly courier: () => CourierBox | null,
    private readonly cadre: Cadre,
    private readonly shared: () => Concepts,
    /** The records the store added since the last call; without it, a push reads the whole log. */
    private readonly drain?: () => readonly Rec[],
  ) {}

  /**
   * Whether a hub waits to hand on what arrived from `party` before acknowledging it: a member's
   * push, so the member's verb returns once the others hold what it wrote. Not another officer's:
   * two officers that share intake are both hubs, and each waiting on the other's push held every
   * acknowledgement until the relay gave up on it (2026-12-18).
   */
  waitsFor(party: string): boolean {
    const user = this.cadre.memberUsers().get(party);
    return user !== undefined && this.interests.entitlement(user).kind !== 'officer';
  }

  /**
   * Marks ids handed to a party without sending them: the cadre sent them as its join, or the party
   * sent them here, so it holds them.
   */
  handedTo(party: string, ids: Iterable<string>): void {
    let handed = this.handed.get(party);
    if (!handed) this.handed.set(party, (handed = new Set()));
    for (const id of ids) handed.add(id);
  }

  /** Hands every party what it lacks; pushes run one at a time, in call order. */
  push(): Promise<void> {
    const next = this.turn.then(() => this.once()).finally(() => this.schedule());
    this.turn = next.catch(() => undefined);
    return next;
  }

  /**
   * A push when the soonest wait is over. A party a send did not reach is tried again by a later
   * push; without this one, a peer with nothing new to write never pushed again, and the party
   * stayed without what the failed send carried (2026-12-18: an officer's send to another officer
   * timed out once, and the second officer never received the first's later records).
   */
  private schedule(): void {
    const at = this.waits[0]?.at;
    if (this.closed || at === undefined || at >= this.timerAt) return;
    if (this.timer) clearTimeout(this.timer);
    this.timerAt = at;
    this.timer = setTimeout(
      () => {
        this.timer = null;
        this.timerAt = Infinity;
        if (!this.closed) void this.push().catch(() => undefined);
      },
      Math.max(0, at - Date.now()),
    );
    this.timer.unref?.();
  }

  /**
   * A party that is plainly there answered that it lacks these records. The next push offers them
   * again whatever a courier said before, and does not sit out the wait of an earlier failure
   * (ADR-0005, amendment of 2026-12-28).
   */
  reoffer(party: string, ids: readonly string[]): void {
    const handed = this.handed.get(party);
    for (const id of ids) handed?.delete(id);
    this.retry.delete(party);
    this.caughtUp.delete(party);
    this.ready.add(party);
  }

  /** Stops the push set for a wait: the daemon is going. */
  close(): void {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private async once(): Promise<void> {
    const courier = this.courier();
    if (!courier) return;
    // A party first seen since the last push is checked in full at this one.
    for (const p of this.cadre.partiesSince(this.seen)) this.ready.add(p);
    this.seen = this.cadre.partyCount();
    if (this.seen === 0) return;
    const shared = this.shared();
    // Invitations, then acceptances, then user keys: a receiver takes an acceptance once it holds
    // the invitation (an acceptance before it is refused, its author unknown: 2026-12-18, an officer
    // invited and accepted between two pushes), a user's first key once an acceptance vouches for
    // the user, and the user's records once it holds the key.
    const rank = (r: Rec): number =>
      r.concept === key(INVITATION)
        ? 0
        : r.concept === key(INVITATION_ANSWER)
          ? 1
          : r.concept === key(USER_KEY)
            ? 2
            : 3;
    // What is new since the last push: from the store's own account of what it added, or, the
    // first time and for a store that keeps none, the whole log less what was already routed.
    let fresh: readonly Rec[];
    if (this.started && this.drain) fresh = this.drain();
    else {
      this.drain?.();
      fresh = (await this.storage.log()).filter((r) => !this.routed.has(r.id));
      this.started = true;
    }
    fresh = fresh.filter((r) => shared.admits(r));
    this.interests.add(fresh);
    for (const r of fresh) this.routed.add(r.id);
    const now = Date.now();
    // A party a send did not reach is checked in full once its wait is over.
    while (this.waits.length > 0 && (this.waits[0]?.at ?? Infinity) <= now) {
      const w = popWait(this.waits);
      if (w && this.retry.get(w.party)?.at === w.at) this.ready.add(w.party);
    }
    // Who this push visits: the parties a fresh record can owe something to, those that receive
    // every record or check the count, those to be checked in full, and a few caught-up parties in
    // turn, checked in full as a safety net. No other caught-up party can be owed anything, so the
    // cost of a push follows what is new and not the size of the network (2026-12-17).
    const visit = new Set<string>();
    const whole = new Set<string>(this.ready);
    /** Caught-up parties owed every vote whose turn it is: the next few records are checked. */
    const some = new Set<string>();
    this.ready.clear();
    const touched = this.interests.touchedBy(fresh);
    if (touched === 'all')
      for (let i = 0; i < this.seen; i++) {
        const p = this.cadre.partyAt(i);
        if (p !== undefined) visit.add(p);
      }
    else {
      for (const u of touched) for (const p of this.cadre.partiesOf(u)) visit.add(p);
      for (const u of this.interests.wide()) for (const p of this.cadre.partiesOf(u)) visit.add(p);
      for (const p of this.cadre.wide()) visit.add(p);
    }
    for (let k = 0; k < Math.min(SWEEP, this.seen); k++) {
      const p = this.cadre.partyAt(this.sweep++ % this.seen);
      if (p === undefined) continue;
      if ((this.caughtUp.get(p)?.kind ?? 'member') === 'member') whole.add(p);
      else if (!whole.has(p)) some.add(p);
    }
    for (const p of [...whole, ...some]) visit.add(p);
    const users = this.cadre.memberUsers();
    const sendTo = async (party: string): Promise<void> => {
      const back = this.retry.get(party);
      if (back && now < back.at) return;
      let handed = this.handed.get(party);
      if (!handed) this.handed.set(party, (handed = new Set()));
      const user = users.get(party);
      const e = user === undefined ? EVERYTHING : this.interests.entitlement(user);
      const was = whole.has(party) ? undefined : this.caughtUp.get(party);
      // Checked in full when it was not caught up; otherwise only what is new and what its grown
      // entitlement newly reaches.
      const owed =
        user === undefined
          ? was === undefined
            ? this.interests.owedSince(EVERYTHING, null, [])
            : [...fresh]
          : this.interests.owedSince(e, was ?? null, fresh);
      if (some.has(party)) {
        const from = this.swept.get(party) ?? 0;
        const next = this.interests.taken(from, SWEEP_RECORDS);
        this.swept.set(party, next.length < SWEEP_RECORDS ? 0 : from + next.length);
        const had = new Set(owed.map((r) => r.id));
        owed.push(...next.filter((r) => !had.has(r.id) && this.interests.wants(e, r)));
      }
      const pending = owed
        .filter((r) => !handed.has(r.id))
        .map((r, i) => ({ r, i }))
        .sort((a, b) => rank(a.r) - rank(b.r) || a.i - b.i)
        .map(({ r }) => r);
      let reached = true;
      // Several records travel in each courier message; a batch that does not arrive leaves its
      // records unhanded for a later push.
      for (const batch of bundled(pending, { stamp: now, entity: 'replicate' })) {
        let sent: string;
        try {
          sent = await courier.send(party, batch.wire);
        } catch {
          sent = 'unreachable';
        }
        if (sent !== 'delivered') {
          reached = false;
          break;
        }
        for (const r of batch.records) handed.add(r.id);
      }
      if (reached) {
        this.caughtUp.set(party, e);
        this.retry.delete(party);
      } else {
        this.caughtUp.delete(party);
        const wait = Math.min(RETRY_MAX_MS, (back?.wait ?? RETRY_FIRST_MS / 2) * 2);
        this.retry.set(party, { at: now + wait, wait });
        pushWait(this.waits, { at: now + wait, party });
      }
    };
    // One party at a time. Sixteen at once were tried (2026-12-18): each officer then had sixteen
    // sends in flight, the bench's in-process voters fell more than the relay's ten seconds behind
    // acknowledging them, and their senders backed off.
    for (const party of visit) if (party !== courier.party) await sendTo(party);
  }
}

interface Wait {
  readonly at: number;
  readonly party: string;
}

/** A min-heap of waits by time. */
function pushWait(h: Wait[], w: Wait): void {
  h.push(w);
  for (let i = h.length - 1; i > 0;) {
    const up = (i - 1) >> 1;
    if ((h[up]?.at ?? 0) <= w.at) break;
    h[i] = h[up]!;
    h[up] = w;
    i = up;
  }
}

function popWait(h: Wait[]): Wait | undefined {
  const top = h[0];
  const last = h.pop();
  if (h.length === 0 || last === undefined) return top;
  h[0] = last;
  for (let i = 0; ;) {
    const l = 2 * i + 1;
    const r = l + 1;
    let m = i;
    if ((h[l]?.at ?? Infinity) < (h[m]?.at ?? Infinity)) m = l;
    if ((h[r]?.at ?? Infinity) < (h[m]?.at ?? Infinity)) m = r;
    if (m === i) break;
    [h[i], h[m]] = [h[m]!, h[i]!];
    i = m;
  }
  return top;
}
