/**
 * The vote pool (ADR-0005 §4, laws F2 and B5): voters who cast find each other through the
 * authority's rendezvous, three or more to a pool, and write one block in which the votes and the
 * voters are kept apart.
 *
 * - **The rendezvous** runs on the officer's peer. It sees only throwaway pool keys, a topic per
 *   ballot and sealed envelopes: it groups the keys present on a topic into a pool once the topic
 *   has been quiet for the pool's quiet window and holds at least `POOL_MIN` of them, or earlier
 *   while keys keep arriving (`POOL_FULL`, `POOL_HOLD_WINDOWS`), and keeps each key's mailbox until
 *   its owner takes it. It never reads a body (`sealTo` under `POOL_INFO`).
 * - **The former** is the pool's first key. Each member seals to it its sealed vote and its
 *   registrant; the former answers each member with the block's body and its stamp.
 * - **The block** is written by its first voter, the member whose registrant sorts first, as
 *   `count.ts` `BlockBody` has it. Each member then signs its own consent, a `VOTE_BLOCK_VOTER` of
 *   the block, with its device key. Every member computes the same block id from the body and the
 *   stamp, so no member signs a block it has not seen in full.
 * - **Ephemeral.** Pool keys, presences and mailboxes live in memory only and end with the pool
 *   (law B5). Only the block and the consents are records.
 *
 * @module
 */

import type { Rec } from '@cosys/meta';

import { VOTE_BLOCK, VOTE_BLOCK_VOTER, key } from '../concepts';
import { record } from '../records';
import { POOL_MAX, POOL_MIN, type BlockBody } from './count';

export const POOL_INFO = 'cosys-vt/pool/1';

/** Upstream's quiet-window bounds and default (vote-engine `POOL_QUIET_MS_*`). */
export const POOL_QUIET_MS_MIN = 1_000;
export const POOL_QUIET_MS_MAX = 60_000;
export const POOL_QUIET_MS_DEFAULT = 10_000;
/**
 * While keys keep arriving a topic is never quiet, so pools also form without a pause: once this many
 * keys are present, or once `POOL_MIN` have been for `POOL_HOLD_WINDOWS` quiet windows. Such a pool
 * leaves the newest `POOL_MIN` keys waiting, so that if they are the last to arrive they still have
 * a pool of their own.
 */
export const POOL_FULL = POOL_MAX + POOL_MIN;
export const POOL_HOLD_WINDOWS = 3;
/** A presence not renewed for this long is dropped from its topic. */
export const PRESENCE_MS = 30_000;

export interface BlockVoterBody {
  readonly election: string;
  readonly ballot: string;
  readonly block: string;
  readonly voter: string;
}

export const blockEntity = (election: string, ballot: string): string =>
  `${election}/${ballot}/block`;
export const blockVoterEntity = (
  election: string,
  ballot: string,
  block: string,
  voter: string,
): string => `${election}/${ballot}/block/${block}/${voter}`;

/** What a member hands the former: its sealed vote, its registrant and the user its device signs as. */
export interface Entry {
  readonly vote: string;
  readonly voter: string;
  readonly author: string;
}

/**
 * What the former hands every member: the block's votes and voters, each sorted on its own so
 * neither list says whose vote is whose (law F2), the user that writes the block, and its stamp.
 */
export interface Formation {
  readonly votes: readonly string[];
  readonly voters: readonly string[];
  /** The user the first voter's device signs as. */
  readonly author: string;
  readonly stamp: number;
}

/** The formation of a pool's entries, in whatever order the former gathered them. */
export function formationOf(entries: readonly Entry[], stamp: number): Formation {
  const first = [...entries].sort((x, y) => (x.voter < y.voter ? -1 : 1))[0];
  return {
    votes: entries.map((e) => e.vote).sort(),
    voters: entries.map((e) => e.voter).sort(),
    author: first?.author ?? '',
    stamp,
  };
}

const sortedApart = (xs: unknown): xs is readonly string[] =>
  Array.isArray(xs) &&
  xs.every((x, i) => typeof x === 'string' && (i === 0 || (xs[i - 1] as string) < x));

/**
 * Whether a member may consent to a formation: at least `POOL_MIN` votes, as many as voters, each
 * list sorted with nothing twice, its own vote and registrant in them, and, when it is the first
 * voter, its own device as the block's author. The lists being sorted is part of the check: a
 * former that kept them in step would show every member who cast which vote.
 */
export function formationHolds(f: Formation, mine: Entry): boolean {
  return (
    typeof f === 'object' &&
    f !== null &&
    sortedApart(f.votes) &&
    sortedApart(f.voters) &&
    f.votes.length === f.voters.length &&
    f.voters.length >= POOL_MIN &&
    f.votes.includes(mine.vote) &&
    f.voters.includes(mine.voter) &&
    (f.voters[0] !== mine.voter || f.author === mine.author)
  );
}

/** The block a pool writes, by the first voter's device. */
export function blockRecord(election: string, ballot: string, form: Formation): Rec<BlockBody> {
  return record({
    concept: key(VOTE_BLOCK),
    author: form.author,
    stamp: form.stamp,
    entity: blockEntity(election, ballot),
    body: { election, ballot, votes: form.votes, voters: form.voters },
  });
}

/** A member's consent that its vote is in the block. */
export function consentRecord(
  block: Rec<BlockBody>,
  voter: string,
  author: string,
  stamp: number,
): Rec<BlockVoterBody> {
  const { election, ballot } = block.body;
  return record({
    concept: key(VOTE_BLOCK_VOTER),
    author,
    stamp,
    entity: blockVoterEntity(election, ballot, block.id, voter),
    refs: [{ role: 'of', target: block.id }],
    body: { election, ballot, block: block.id, voter },
  });
}

/** A pool the rendezvous formed: its members' pool keys, sorted, and when it formed. */
export interface Formed {
  readonly id: string;
  readonly topic: string;
  readonly members: readonly string[];
  readonly at: number;
}

export type Presence =
  | { readonly state: 'waiting'; readonly size: number }
  | { readonly state: 'formed'; readonly pool: Formed };

/**
 * The rendezvous's state: who is present on each topic, which pools formed, and the mailboxes. It
 * keeps no record and reads no envelope.
 */
export class Rendezvous {
  private readonly present = new Map<
    string,
    Map<string, { readonly seen: number; readonly quietMs: number }>
  >();
  /** When each topic last gained a key. */
  private readonly changed = new Map<string, number>();
  /** Since when each topic has held enough keys for a pool, counted again from each pool it forms. */
  private readonly enough = new Map<string, number>();
  private readonly pools = new Map<string, Formed>();
  private readonly boxes = new Map<string, unknown[]>();
  private formed = 0;

  constructor(private readonly now: () => number) {}

  /** Marks `poolKey` present on `topic` and answers whether its pool has formed. */
  presence(topic: string, poolKey: string, quietMs: number): Presence {
    const had = this.pools.get(poolKey);
    if (had) return { state: 'formed', pool: had };
    const at = this.now();
    const here = this.present.get(topic) ?? new Map();
    this.present.set(topic, here);
    for (const [k, p] of here) if (at - p.seen > PRESENCE_MS) here.delete(k);
    if (here.size < POOL_MIN) this.enough.delete(topic);
    if (!here.has(poolKey)) this.changed.set(topic, at);
    here.set(poolKey, { seen: at, quietMs });
    if (here.size >= POOL_MIN && !this.enough.has(topic)) this.enough.set(topic, at);
    // No one key can hold the others up for longer than the longest window `send` allows.
    const quiet = Math.min(
      POOL_QUIET_MS_MAX,
      Math.max(...[...here.values()].map((p) => p.quietMs)),
    );
    const paused = at - (this.changed.get(topic) ?? at) >= quiet;
    const held = at - (this.enough.get(topic) ?? at) >= POOL_HOLD_WINDOWS * quiet;
    if (here.size >= POOL_MIN && (paused || held || here.size >= POOL_FULL)) {
      // In the order they arrived: a Map keeps it. Without a pause the newest few stay behind.
      const arrived = [...here.keys()];
      const keys = (paused ? arrived : arrived.slice(0, -POOL_MIN)).sort();
      if (keys.length >= POOL_MIN) {
        this.enough.delete(topic);
        // As few pools as the maximum allows, sizes as even as they can be.
        const n = Math.ceil(keys.length / POOL_MAX);
        for (let i = 0; i < n; i++) {
          const members = keys.filter((_, j) => j % n === i);
          const pool: Formed = { id: `p${++this.formed}`, topic, members, at };
          for (const m of members) {
            this.pools.set(m, pool);
            here.delete(m);
          }
        }
        if (here.size >= POOL_MIN) this.enough.set(topic, at);
      }
      const mine = this.pools.get(poolKey);
      if (mine) return { state: 'formed', pool: mine };
    }
    return { state: 'waiting', size: here.size };
  }

  /** Leaves an envelope for a pool key. */
  put(to: string, envelope: unknown): void {
    this.boxes.set(to, [...(this.boxes.get(to) ?? []), envelope]);
  }

  /** Hands a pool key its envelopes and empties its mailbox. */
  take(poolKey: string): unknown[] {
    const got = this.boxes.get(poolKey) ?? [];
    this.boxes.delete(poolKey);
    return got;
  }

  /** Forgets a pool key: its presence, its pool and its mailbox. */
  leave(poolKey: string): void {
    for (const here of this.present.values()) here.delete(poolKey);
    this.pools.delete(poolKey);
    this.boxes.delete(poolKey);
  }
}
