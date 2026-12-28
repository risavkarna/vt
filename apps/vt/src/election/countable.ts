/**
 * Which blocks count (ADR-0004 and ADR-0005, amendments of 2026-12-28; laws E3, E4, E7, H6).
 *
 * A block counts when it is whole, was witnessed before the close, and none of its voters was in a
 * block that counted before it. Each part is a function of the records held, never of the order they
 * arrived in:
 *
 * - **Whole.** Every voter of the block consented to it, by a device that was the voter's when the
 *   block was witnessed. A device's removal takes nothing back from a block witnessed before it.
 * - **Witnessed.** A quorum of the declared TSAs stamped the block inside the casting period. The
 *   writer's own stamp decides nothing: it is a claim, and a late block can carry an early one.
 * - **Once.** Blocks are taken by witnessed time, then id. The votes of a block cannot be told apart
 *   by voter (law F2), so a block with a voter already counted is left out whole. Its other voters
 *   learn that while voting is open and pool again (`verbs/send.ts`).
 *
 * The officers' result seal then lists the blocks that count and the device removals they took into
 * account. Once a quorum has signed one list, the count is over that list alone, so a record that
 * arrives later changes nothing (law E7).
 *
 * @module
 */

import { sealCounts, targets, type PenLog, type Rec } from '@cosys/meta';

import {
  ASSOCIATION,
  RESULT_SEAL,
  RETRACTION,
  VOTE_BLOCK,
  VOTE_BLOCK_VOTER,
  key,
} from '../concepts';
import { userIdOf } from '../governance/found';
import type { BlockBody, ResultBody } from './count';
import { officerRule, type ElectionBody } from './election';
import { witnessedBlocks } from './witness';

/**
 * - `counts`: it counts.
 * - `incomplete`: a voter's consent is missing, or came from a device removed by then.
 * - `unwitnessed`: whole, and too few TSAs have stamped it yet.
 * - `late`: witnessed outside the casting period.
 * - `void`: a voter of it is in a block that counts before it.
 */
export type BlockState = 'counts' | 'incomplete' | 'unwitnessed' | 'late' | 'void';

/** What a quorum of officers sealed: the blocks that count and the removals they knew of. */
export interface SealedList {
  readonly root: string;
  readonly blocks: readonly string[];
  readonly removals: readonly string[];
}

const same = (a: SealedList, b: SealedList): boolean =>
  a.root === b.root &&
  JSON.stringify([a.blocks, a.removals]) === JSON.stringify([b.blocks, b.removals]);

/**
 * The list a quorum of officers signed alike, or `null`. Two different lists that each have a quorum
 * are a conflict, and neither is taken: which came first is not a fact every peer can agree on.
 */
export function sealedList(
  log: PenLog,
  election: ElectionBody,
  electionId: string,
): SealedList | null {
  const sealed = sealedLists(log, election, electionId);
  return sealed.length === 1 ? (sealed[0] ?? null) : null;
}

/** Every list a quorum of officers signed alike: more than one is a conflict, and none is sealed. */
export function sealedLists(log: PenLog, election: ElectionBody, electionId: string): SealedList[] {
  const lists: { readonly list: SealedList; readonly by: Set<string> }[] = [];
  for (const r of log.ofConcept(key(RESULT_SEAL))) {
    const b = r.body as ResultBody;
    if (b.election !== electionId) continue;
    const had = lists.find((x) => same(x.list, b));
    if (had) had.by.add(r.author);
    else lists.push({ list: b, by: new Set([r.author]) });
  }
  return lists
    .filter(
      (x) =>
        sealCounts(
          officerRule(election),
          [...x.by].map((by) => ({ by })),
        ).counts,
    )
    .map((x) => x.list);
}

interface Device {
  /** The device's user id: what a record it signs names as its author. */
  readonly user: string;
  /** When it stopped being the registrant's, by the earliest removal; Infinity while it is. */
  readonly until: number;
}

/** What removes an association: a retraction of it, or a re-association that supersedes it. */
function removalsIn(log: PenLog): Rec[] {
  return [
    ...log.ofConcept(key(RETRACTION)).filter((r) => {
      const [t] = targets(r, 'retracts');
      return t !== undefined && log.get(t)?.concept === key(ASSOCIATION);
    }),
    ...log.ofConcept(key(ASSOCIATION)).filter((r) => targets(r, 'supersedes').length > 0),
  ];
}

/** The ids of every device removal held, sorted: what an officer's seal lists. */
export const removalIds = (log: PenLog): string[] =>
  removalsIn(log)
    .map((r) => r.id)
    .sort();

/** Each association's device by its user id, worked out once per record. */
const users = new WeakMap<Rec, string>();
const userOf = (a: Rec): string => {
  const had = users.get(a);
  if (had !== undefined) return had;
  const user = userIdOf((a.body as { deviceKey: string }).deviceKey);
  users.set(a, user);
  return user;
};

/** Every device ever associated with each registrant, and until when. */
function devicesOf(log: PenLog, only: ReadonlySet<string> | null): Map<string, Device[]> {
  const until = new Map<string, number>();
  for (const r of removalsIn(log)) {
    if (only && !only.has(r.id)) continue;
    for (const t of [...targets(r, 'retracts'), ...targets(r, 'supersedes')])
      until.set(t, Math.min(until.get(t) ?? Infinity, r.stamp));
  }
  const out = new Map<string, Device[]>();
  for (const a of log.ofConcept(key(ASSOCIATION))) {
    const b = a.body as { registrant: string };
    const mine = out.get(b.registrant) ?? [];
    mine.push({ user: userOf(a), until: until.get(a.id) ?? Infinity });
    out.set(b.registrant, mine);
  }
  return out;
}

/**
 * Per block, a test of whether each voter of it consented, by the voter's own key or a device that
 * was the voter's until after `at` (a block not witnessed yet is asked with Infinity, so every
 * removal held counts against it).
 */
export function wholeness(
  log: PenLog,
  electionId: string,
  removals: readonly string[] | null = null,
): (block: Rec<BlockBody>, at: number) => boolean {
  const devices = devicesOf(log, removals === null ? null : new Set(removals));
  const signers = new Map<string, Set<string>>();
  for (const r of log.ofConcept(key(VOTE_BLOCK_VOTER))) {
    const b = r.body as { election: string; block: string; voter: string };
    if (b.election !== electionId) continue;
    const k = `${b.block}\u0000${b.voter}`;
    const had = signers.get(k);
    if (had) had.add(r.author);
    else signers.set(k, new Set([r.author]));
  }
  return (block, at) => {
    const { votes, voters } = block.body;
    if (votes.length !== voters.length || new Set(voters).size !== voters.length) return false;
    return voters.every((v) => {
      const by = signers.get(`${block.id}\u0000${v}`);
      if (!by) return false;
      if (by.has(v)) return true;
      return (devices.get(v) ?? []).some(
        (d) => by.has(d.user) && (d.until === Infinity || d.until > at),
      );
    });
  };
}

export interface Judged {
  readonly block: Rec<BlockBody>;
  /** When it was witnessed, or null. */
  readonly at: number | null;
  readonly state: BlockState;
}

/** The blocks of an election, by witnessed time then id, those not witnessed last. */
export function inWitnessedOrder(
  log: PenLog,
  election: ElectionBody,
  electionId: string,
): { readonly block: Rec<BlockBody>; readonly at: number | null }[] {
  const at = witnessedBlocks(log, election);
  return (log.ofConcept(key(VOTE_BLOCK)) as Rec<BlockBody>[])
    .filter((r) => r.body.election === electionId)
    .map((block) => ({ block, at: at(block.id) }))
    .sort(
      (a, b) =>
        (a.at ?? Infinity) - (b.at ?? Infinity) ||
        (a.block.id < b.block.id ? -1 : a.block.id > b.block.id ? 1 : 0),
    );
}

/**
 * Every block of an election with its state. `cutoff` is the end of the casting period: the
 * witnessed close, or the election's own deadline when that is earlier or nothing is witnessed yet.
 */
export function judgeBlocks(
  log: PenLog,
  election: ElectionBody,
  electionId: string,
  cutoff: number,
): Judged[] {
  const whole = wholeness(log, electionId);
  const counted = new Map<string, Set<string>>();
  return inWitnessedOrder(log, election, electionId).map(({ block, at }): Judged => {
    if (!whole(block, at ?? Infinity)) return { block, at, state: 'incomplete' };
    if (at === null) return { block, at, state: 'unwitnessed' };
    if (at < election.castingOpens || at >= cutoff) return { block, at, state: 'late' };
    const seen = counted.get(block.body.ballot) ?? new Set<string>();
    counted.set(block.body.ballot, seen);
    if (block.body.voters.some((v) => seen.has(v))) return { block, at, state: 'void' };
    for (const v of block.body.voters) seen.add(v);
    return { block, at, state: 'counts' };
  });
}

/**
 * The blocks of a sealed list this peer holds and finds sound: whole under the list's own removals,
 * witnessed before the election's deadline, and no voter twice on a ballot. Officers cannot seal a
 * block that breaks these into the count; a block missing here gives another root than the sealed
 * one, which the results read reports. Each test only turns true as records arrive.
 */
export function soundIn(
  list: SealedList,
  log: PenLog,
  election: ElectionBody,
  electionId: string,
): Judged[] {
  const listed = new Set(list.blocks);
  const whole = wholeness(log, electionId, list.removals);
  const counted = new Map<string, Set<string>>();
  const out: Judged[] = [];
  const held = inWitnessedOrder(log, election, electionId)
    .filter(({ block }) => listed.has(block.id))
    .sort((a, b) => (a.block.id < b.block.id ? -1 : 1));
  for (const { block, at } of held) {
    if (at === null || at >= election.castingCloses || !whole(block, at)) continue;
    const seen = counted.get(block.body.ballot) ?? new Set<string>();
    counted.set(block.body.ballot, seen);
    if (block.body.voters.some((v) => seen.has(v))) continue;
    for (const v of block.body.voters) seen.add(v);
    out.push({ block, at, state: 'counts' });
  }
  return out;
}
