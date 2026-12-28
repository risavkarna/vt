/**
 * The pool's traffic over the courier (ADR-0005 §4): a voter's peer asks the officer's peer, which
 * runs the rendezvous (`election/pool.ts` `Rendezvous`), and waits for its answer.
 *
 * A request and its answer are courier messages, not records of any concept: the arrival door
 * never sees them, no store keeps them, and replication never hands them on (law B5). Each carries
 * a fresh nonce; the answer names it. The rendezvous answers the party the request names. What a
 * voter puts in a mailbox is an envelope sealed to the recipient's pool key, so the officer's peer
 * relays bodies it cannot read.
 *
 * @module
 */

import { randomBytes } from 'node:crypto';

import type { Rec } from '@cosys/meta';

import type { CourierBox } from './boxes/courier';
import type { VoteState } from './daemon/counting';
import { POOL_MAX } from './election/count';
import { Rendezvous } from './election/pool';
import { record } from './records';

export const POOL_REQUEST = 'cosys-pool-request';
export const POOL_ANSWER = 'cosys-pool-answer';

export type PoolRequest =
  | { readonly op: 'poll' }
  | {
      readonly op: 'present';
      readonly topic: string;
      readonly poolKey: string;
      readonly quietMs: number;
    }
  | { readonly op: 'put'; readonly to: string; readonly envelope: unknown }
  | { readonly op: 'take'; readonly poolKey: string }
  | { readonly op: 'leave'; readonly poolKey: string }
  /** What an officer holds of a voter's vote in a block, and whether it counts as things stand. */
  | {
      readonly op: 'vote';
      readonly election: string;
      readonly block: string;
      readonly voter: string;
    }
  /** Which of these voters are in a block that counts on the ballot. */
  | {
      readonly op: 'counted';
      readonly election: string;
      readonly ballot: string;
      readonly voters: readonly string[];
    };

/** What an officer's peer reads from its records to answer `vote` and `counted`. */
export interface Counts {
  state(election: string, block: string, voter: string): Promise<VoteState>;
  counted(election: string, ballot: string, voters: readonly string[]): Promise<readonly string[]>;
}

type Body = Readonly<Record<string, unknown>>;

export class PoolUnreachable extends Error {
  override readonly name = 'PoolUnreachable';
}

/** One peer's end of the pool traffic: the rendezvous on an officer's peer, the asker on any. */
export class PoolWire {
  private readonly waiting = new Map<string, (answer: Body) => void>();
  readonly rendezvous: Rendezvous;

  constructor(
    private readonly courier: () => CourierBox | null,
    private readonly now: () => number = Date.now,
    /** Set on an officer's peer: a peer without it answers `vote` and `counted` with nothing. */
    private readonly counts?: () => Counts | null,
  ) {
    this.rendezvous = new Rendezvous(now);
  }

  /** Takes a pool message, if `r` is one. */
  async take(r: Rec): Promise<boolean> {
    if (r.concept === POOL_ANSWER) {
      const b = r.body as Body;
      this.waiting.get(String(b.nonce))?.(b);
      return true;
    }
    if (r.concept !== POOL_REQUEST) return false;
    const b = r.body as Body & { readonly request: PoolRequest };
    const answer = await this.serve(b.request).catch((): Body => ({ ok: false }));
    await this.courier()
      ?.send(
        String(b.party),
        record({
          concept: POOL_ANSWER,
          author: 'pool',
          stamp: this.now(),
          entity: `pool/${String(b.nonce)}`,
          body: { nonce: String(b.nonce), ...answer },
        }),
      )
      .catch(() => undefined);
    return true;
  }

  private async serve(q: PoolRequest): Promise<Body> {
    switch (q?.op) {
      case 'poll':
        return { ok: true };
      case 'present':
        return { ok: true, presence: this.rendezvous.presence(q.topic, q.poolKey, q.quietMs) };
      case 'put':
        this.rendezvous.put(q.to, q.envelope);
        return { ok: true };
      case 'take':
        return { ok: true, envelopes: this.rendezvous.take(q.poolKey) };
      case 'leave':
        this.rendezvous.leave(q.poolKey);
        return { ok: true };
      case 'vote': {
        const c = this.counts?.();
        if (!c || ![q.election, q.block, q.voter].every((x) => typeof x === 'string'))
          return { ok: false };
        return { ok: true, state: await c.state(q.election, q.block, q.voter) };
      }
      case 'counted': {
        const c = this.counts?.();
        const { voters } = q;
        // A block holds at most POOL_MAX voters, so no honest member asks about more.
        if (!c || !Array.isArray(voters) || voters.length > POOL_MAX) return { ok: false };
        return { ok: true, counted: await c.counted(q.election, q.ballot, voters) };
      }
      default:
        return { ok: false };
    }
  }

  /** Asks the rendezvous at `to` and waits up to `waitMs` for its answer. */
  async ask(to: string, request: PoolRequest, waitMs: number): Promise<Body> {
    const courier = this.courier();
    if (!courier) throw new PoolUnreachable('no courier');
    const nonce = randomBytes(16).toString('hex');
    const answered = new Promise<Body>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(nonce);
        reject(new PoolUnreachable('no answer'));
      }, waitMs);
      this.waiting.set(nonce, (b) => {
        clearTimeout(timer);
        this.waiting.delete(nonce);
        resolve(b);
      });
    });
    // The wait starts before the send, and a send slower than the wait (a relay slow to take it)
    // rejected the answer before anything awaited it: the rejection went unhandled and took the
    // process down (2026-12-18, four thousand voters on a loaded laptop). It is handled here and
    // still reaches the caller through the promise returned below.
    answered.catch(() => undefined);
    const sent = await courier
      .send(
        to,
        record({
          concept: POOL_REQUEST,
          author: 'pool',
          stamp: this.now(),
          entity: `pool/${nonce}`,
          body: { nonce, party: courier.party, request } as unknown as Body,
        }),
      )
      .catch(() => 'unreachable' as const);
    if (sent !== 'delivered') {
      this.waiting.get(nonce)?.({ ok: false, unreachable: true });
      throw new PoolUnreachable('unreachable');
    }
    return answered;
  }
}
