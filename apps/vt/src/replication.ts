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
import { INVITATION_ANSWER, USER_KEY, key } from './concepts';
import { Interests, type Entitlement } from './interest';

/** How often a caught-up party is checked against the whole log anyway. */
const FULL_PASS_MS = 60_000;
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
   * Each party that holds everything it is owed, with the entitlement signature it was checked at
   * and when it was last checked in full. While the signature holds, a pass checks it against the
   * records new since the last pass only (2026-12-17: every pass filtered the whole log once per
   * member, so a join cost grew with the square of the network).
   */
  private readonly caughtUp = new Map<string, { readonly e: Entitlement; readonly at: number }>();
  /** The records every caught-up party has been checked against. */
  private readonly routed = new Set<string>();
  /** Every shared record this peer holds, indexed by whose interest it is in. */
  private readonly interests = new Interests();
  private started = false;
  /** A party a send did not reach waits before it is tried again, doubling up to a minute. */
  private readonly retry = new Map<string, { readonly at: number; readonly wait: number }>();
  private turn: Promise<void> = Promise.resolve();

  constructor(
    private readonly storage: StorageBox,
    private readonly courier: () => CourierBox | null,
    private readonly cadre: Cadre,
    private readonly shared: () => Concepts,
    /** The records the store added since the last call; without it, a push reads the whole log. */
    private readonly drain?: () => readonly Rec[],
  ) {}

  /** Marks ids handed to a party without sending them: the cadre sent them as its join. */
  handedTo(party: string, ids: Iterable<string>): void {
    let handed = this.handed.get(party);
    if (!handed) this.handed.set(party, (handed = new Set()));
    for (const id of ids) handed.add(id);
  }

  /** Hands every party what it lacks; pushes run one at a time, in call order. */
  push(): Promise<void> {
    const next = this.turn.then(() => this.once());
    this.turn = next.catch(() => undefined);
    return next;
  }

  private async once(): Promise<void> {
    const courier = this.courier();
    if (!courier) return;
    const parties = this.cadre.parties().filter((p) => p !== courier.party);
    if (parties.length === 0) return;
    const shared = this.shared();
    // Acceptances first, then user keys: a receiver takes a user's first key once an acceptance
    // vouches for the user, and the user's records once it holds the key.
    const rank = (r: Rec): number =>
      r.concept === key(INVITATION_ANSWER) ? 0 : r.concept === key(USER_KEY) ? 1 : 2;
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
    // A member this peer admitted receives its interest; a party this peer joined through, an
    // officer's, receives everything (ADR-0010, interest sets).
    const users = this.cadre.memberUsers();
    const now = Date.now();
    for (const party of parties) {
      const back = this.retry.get(party);
      if (back && now < back.at) continue;
      let handed = this.handed.get(party);
      if (!handed) this.handed.set(party, (handed = new Set()));
      const user = users.get(party);
      const e = user === undefined ? EVERYTHING : this.interests.entitlement(user);
      const was = this.caughtUp.get(party);
      // Checked in full when it was not caught up, and once a minute; otherwise only what is new
      // and what its grown entitlement newly reaches.
      const whole = was === undefined || now - was.at > FULL_PASS_MS;
      const owed =
        user === undefined
          ? whole
            ? this.interests.owedSince(EVERYTHING, null, [])
            : [...fresh]
          : this.interests.owedSince(e, whole ? null : was.e, fresh);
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
        this.caughtUp.set(party, { e, at: whole ? now : was.at });
        this.retry.delete(party);
      } else {
        this.caughtUp.delete(party);
        const wait = Math.min(RETRY_MAX_MS, (back?.wait ?? RETRY_FIRST_MS / 2) * 2);
        this.retry.set(party, { at: now + wait, wait });
      }
    }
  }
}
