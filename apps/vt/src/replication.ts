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

import { PenLog, type Rec, type Registry as Concepts } from '@cosys/meta';

import { bundled } from './bundles';
import type { CourierBox } from './boxes/courier';
import type { StorageBox } from './boxes/storage';
import type { Cadre } from './cadre';
import { INVITATION_ANSWER, USER_KEY, key } from './concepts';
import { membersOf } from './interest';

export class Replicator {
  /** Ids handed to each party this boot. */
  private readonly handed = new Map<string, Set<string>>();
  private turn: Promise<void> = Promise.resolve();

  constructor(
    private readonly storage: StorageBox,
    private readonly courier: () => CourierBox | null,
    private readonly cadre: Cadre,
    private readonly shared: () => Concepts,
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
    const records: Rec[] = (await this.storage.log())
      .filter((r) => shared.admits(r))
      .map((r, i) => ({ r, i }))
      .sort((a, b) => rank(a.r) - rank(b.r) || a.i - b.i)
      .map(({ r }) => r);
    // A member this peer admitted receives its interest; a party this peer joined through, an
    // officer's, receives everything (ADR-0010, interest sets).
    const users = this.cadre.memberUsers();
    const owedTo = users.size === 0 ? null : membersOf(PenLog.of(records));
    for (const party of parties) {
      let handed = this.handed.get(party);
      if (!handed) this.handed.set(party, (handed = new Set()));
      const user = users.get(party);
      const owed = user === undefined || !owedTo ? records : owedTo(user, records);
      const pending = owed.filter((r) => !handed.has(r.id));
      if (pending.length === 0) continue;
      // Several records travel in each courier message; a batch that does not arrive leaves its
      // records unhanded for a later push.
      for (const batch of bundled(pending, { stamp: Date.now(), entity: 'replicate' })) {
        let sent: string;
        try {
          sent = await courier.send(party, batch.wire);
        } catch {
          sent = 'unreachable';
        }
        if (sent !== 'delivered') break;
        for (const r of batch.records) handed.add(r.id);
      }
    }
  }
}
