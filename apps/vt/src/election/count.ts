/**
 * Casting together and counting together (ADR-0005 §4 and §5; laws E3, E5, F1 to F5, T8).
 *
 * In the common casting period every final vote goes into a pool. Pools form from all the final
 * votes of a ballot at once, three to sixteen to a pool, and each pool writes one block in which the
 * votes and the voters are kept apart (law F2). Counting is a fold over the blocks every party
 * holds, once the TSAs have witnessed polls closed. The result counts when a quorum of officers
 * signs the same tally root (ADR-0004).
 *
 * @module
 */

import type { PenLog, Rec } from '@cosys/meta';

import { ANCHOR, RESULT_SEAL, VOTE_BLOCK, key } from '../concepts';
import { canonicalJson, record, sha256 } from '../records';
import { electionIn, type ElectionBody } from './election';
import { openVotes, releasedSecret } from './keys';
import type { FinalBody } from './vote';
import { inWitnessedOrder, sealedList } from './countable';
import { witnessedAt } from './witness';

export const POOL_MIN = 3;
export const POOL_MAX = 16;

export interface BlockBody {
  readonly election: string;
  readonly ballot: string;
  /** The sealed votes, sorted: no position links a vote to a voter (F2), and no one reads one before k releases. */
  readonly votes: readonly string[];
  /** The voters, sorted. */
  readonly voters: readonly string[];
}

export interface Pooled {
  readonly blocks: Rec<BlockBody>[];
  /** Why a final vote did not go into a block. */
  readonly refused: readonly {
    readonly voter: string;
    readonly ballot: string;
    readonly reason: string;
  }[];
}

/**
 * Forms the blocks of one casting period from every final vote cast in it. Refuses a vote cast
 * outside the period, by a voter not on the roll, or a second, different final vote of one voter on
 * one ballot (both are refused: by construction there is never one, law T8).
 */
export function formBlocks(
  finals: readonly Rec<FinalBody>[],
  election: ElectionBody,
  electionId: string,
  roll: readonly string[],
  at: number,
): Pooled {
  const refused: { voter: string; ballot: string; reason: string }[] = [];
  if (at < election.castingOpens || at >= election.castingCloses) {
    return {
      blocks: [],
      refused: finals.map((f) => ({
        voter: f.author,
        ballot: f.body.ballot,
        reason: 'outside the casting period',
      })),
    };
  }
  const onRoll = new Set(roll);
  const byBallot = new Map<string, Map<string, Rec<FinalBody>[]>>();
  const conflicted = new Set<string>();
  for (const f of finals) {
    if (f.body.election !== electionId) continue;
    if (!onRoll.has(f.author)) {
      refused.push({ voter: f.author, ballot: f.body.ballot, reason: 'not on the final roll' });
      continue;
    }
    const m = byBallot.get(f.body.ballot) ?? new Map<string, Rec<FinalBody>[]>();
    const had = m.get(f.author) ?? [];
    if (had.length > 0 && !had.some((x) => x.id === f.id))
      conflicted.add(`${f.body.ballot}\u0000${f.author}`);
    if (!had.some((x) => x.id === f.id)) had.push(f);
    m.set(f.author, had);
    byBallot.set(f.body.ballot, m);
  }
  const blocks: Rec<BlockBody>[] = [];
  for (const [ballot, m] of [...byBallot.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const ok = [...m.values()].flat().filter((f) => {
      if (!conflicted.has(`${ballot}\u0000${f.author}`)) return true;
      refused.push({ voter: f.author, ballot, reason: 'two different final votes' });
      return false;
    });
    if (ok.length < POOL_MIN) {
      for (const f of ok)
        refused.push({ voter: f.author, ballot, reason: `fewer than ${POOL_MIN} votes to pool` });
      continue;
    }
    // A fixed shuffle every party can repeat: order by a hash of the vote's id.
    const order = ok.sort((a, b) => (sha256(a.id) < sha256(b.id) ? -1 : 1));
    // As few pools as the maximum allows, sizes as even as they can be: each holds POOL_MIN to POOL_MAX.
    const n = Math.ceil(order.length / POOL_MAX);
    const pools: Rec<FinalBody>[][] = Array.from({ length: n }, () => []);
    order.forEach((f, i) => (pools[i % n] as Rec<FinalBody>[]).push(f));
    for (const pool of pools) {
      const voters = pool.map((f) => f.author).sort();
      blocks.push(
        record({
          concept: key(VOTE_BLOCK),
          author: voters[0] as string,
          stamp: at,
          entity: `${electionId}/${ballot}/block`,
          body: {
            election: electionId,
            ballot,
            votes: pool.map((f) => f.body.sealed).sort(),
            voters,
          },
        }),
      );
    }
  }
  return { blocks, refused };
}

export interface Tally {
  /** Per ballot, per option, the count. Every option appears, at zero if no one chose it. */
  readonly counts: Readonly<Record<string, Readonly<Record<string, number>>>>;
  /** The blocks counted, by id, sorted: what a result seal lists. */
  readonly blocks: readonly string[];
  /** Voters found in two blocks of one ballot: counted once, in the first block, and listed. */
  readonly disputed: readonly string[];
  /** Blocks left out, with the reason. */
  readonly excluded: readonly { readonly block: string; readonly reason: string }[];
}

/**
 * The tally: a fold over the blocks in canonical order, so every party gets the same answer from
 * the same records (laws B3, F5). `null` until the TSAs witness polls closed (law E4) and k
 * keyholders have released good shares after it (F6, F8). A block not witnessed inside the casting
 * period (law E4), with a voter not on the roll, whose vote and voter counts differ (law F3), or with
 * a vote that does not open to an option of its ballot is excluded. Blocks are taken in the order
 * they were witnessed. Once a quorum of officers sealed a list, only its blocks are read (law E7).
 */
export function tally(
  log: PenLog,
  election: ElectionBody,
  electionId: string,
  roll: readonly string[],
): Tally | null {
  const closedAt = witnessedAt(log, election, electionId, 'polls_closed');
  if (closedAt === null) return null;
  const secret = releasedSecret(log, election, electionId);
  if (!secret) return null;
  // A counted vote is witnessed before the witnessed close, never after it. The election's own
  // deadline is a floor, so a late witness never admits a block past `castingCloses`. Under a
  // sealed list the close no longer moves: an earlier stamp on it that arrives later is ignored.
  const sealed = sealedList(log, election, electionId);
  const listed = sealed && new Set(sealed.blocks);
  const cutoff = sealed ? election.castingCloses : Math.min(closedAt, election.castingCloses);
  const onRoll = new Set(roll);
  const counts: Record<string, Record<string, number>> = {};
  for (const b of election.ballots) counts[b.id] = Object.fromEntries(b.options.map((o) => [o, 0]));
  const seen = new Map<string, Set<string>>();
  const disputed = new Set<string>();
  const excluded: { block: string; reason: string }[] = [];
  const blocks: string[] = [];
  for (const { block: r, at } of inWitnessedOrder(log, election, electionId)) {
    if (listed && !listed.has(r.id)) continue;
    const b = r.body;
    const ballot = counts[b.ballot];
    if (!ballot) excluded.push({ block: r.id, reason: 'no such ballot' });
    else if (at === null) excluded.push({ block: r.id, reason: 'not witnessed' });
    else if ((!sealed && at < election.castingOpens) || at >= cutoff)
      excluded.push({ block: r.id, reason: 'witnessed outside the casting period' });
    else if (b.votes.length !== b.voters.length)
      excluded.push({ block: r.id, reason: 'votes and voters differ in number' });
    else if (new Set(b.voters).size !== b.voters.length)
      excluded.push({ block: r.id, reason: 'a voter appears twice' });
    else if (!b.voters.every((v) => onRoll.has(v)))
      excluded.push({ block: r.id, reason: 'a voter is not on the roll' });
    else {
      const choices = openVotes(secret, b.votes, electionId, b.ballot);
      if (!choices.every((c): c is string => c !== null && c in ballot)) {
        excluded.push({ block: r.id, reason: 'a vote does not open to an option' });
        continue;
      }
      const s = seen.get(b.ballot) ?? new Set<string>();
      const again = b.voters.filter((v) => s.has(v));
      if (again.length > 0) {
        again.forEach((v) => disputed.add(v));
        excluded.push({ block: r.id, reason: 'a voter is already counted on this ballot' });
        continue;
      }
      b.voters.forEach((v) => s.add(v));
      seen.set(b.ballot, s);
      for (const c of choices as string[]) ballot[c] = (ballot[c] ?? 0) + 1;
      blocks.push(r.id);
    }
  }
  return { counts, blocks: blocks.sort(), disputed: [...disputed].sort(), excluded };
}

/**
 * What officers sign: the counts and the blocks they come from. What was left out, and why, is a
 * note for a person: it grows as late blocks arrive, and the root must not.
 */
export const tallyRoot = (t: Tally): string =>
  sha256(canonicalJson({ counts: t.counts, blocks: t.blocks }));

export interface ResultBody {
  readonly election: string;
  readonly root: string;
  /** The blocks that count, by id, sorted. */
  readonly blocks: readonly string[];
  /** The device removals taken into account, by id, sorted. */
  readonly removals: readonly string[];
}

/** An officer's signature on a tally root. */
export function signResult(
  officer: string,
  election: ElectionBody,
  electionId: string,
  t: Tally,
  at: number,
): Rec<ResultBody> {
  if (!election.officers.includes(officer))
    throw new Error(`${officer} is not an officer of this election`);
  return record({
    concept: key(RESULT_SEAL),
    author: officer,
    stamp: at,
    entity: `${electionId}/result`,
    refs: [{ role: 'seals', target: electionId }],
    // A rehearsal's voters sign with their own keys: no device was ever removed.
    body: { election: electionId, root: tallyRoot(t), blocks: t.blocks, removals: [] },
  });
}

export type Result =
  | { readonly status: 'open' }
  | { readonly status: 'pending'; readonly tally: Tally; readonly signed: readonly string[] }
  | { readonly status: 'sealed'; readonly tally: Tally; readonly root: string };

/** The result: open before polls close, pending until a quorum signs this tally's root, then sealed (E5). */
export function result(
  log: PenLog,
  election: ElectionBody,
  electionId: string,
  roll: readonly string[],
): Result {
  const t = tally(log, election, electionId, roll);
  if (!t) return { status: 'open' };
  const root = tallyRoot(t);
  // Sealed is a quorum on one list. Two lists with a quorum each are a conflict: pending, for the
  // officers to settle, and never whichever of them this peer's own count agrees with.
  if (sealedList(log, election, electionId)?.root === root)
    return { status: 'sealed', tally: t, root };
  const signed = [
    ...new Set(
      log
        .ofConcept(key(RESULT_SEAL))
        .filter(
          (r) =>
            (r.body as ResultBody).election === electionId && (r.body as ResultBody).root === root,
        )
        .map((r) => r.author),
    ),
  ].sort();
  return { status: 'pending', tally: t, signed };
}

export interface AnchorBody {
  readonly election: string;
  /** SHA-256 of the sorted ids of the counted blocks. */
  readonly setHash: string;
  /** Where it was published, for a person to check. */
  readonly store: string;
}

/**
 * The hash of the final set: the sorted ids of the blocks the officers sealed, or before a seal of
 * every block of this election in the log.
 */
export const finalSetHash = (log: PenLog, electionId: string): string => {
  const e = electionIn(log, electionId);
  return sha256(
    canonicalJson(
      (e && sealedList(log, e, electionId)?.blocks) ??
        log
          .ofConcept(key(VOTE_BLOCK))
          .filter((r) => (r.body as BlockBody).election === electionId)
          .map((r) => r.id)
          .sort(),
    ),
  );
};

/** An anchor record: the final set's hash, as published to a durable store (ADR-0005 §6). */
export const anchor = (
  officer: string,
  electionId: string,
  log: PenLog,
  store: string,
  at: number,
): Rec<AnchorBody> =>
  record({
    concept: key(ANCHOR),
    author: officer,
    stamp: at,
    entity: `${electionId}/anchor`,
    refs: [{ role: 'subject', target: electionId }],
    body: { election: electionId, setHash: finalSetHash(log, electionId), store },
  });

/** Whether every anchor in the log matches the final set the log holds (law T8). */
export const anchorsMatch = (log: PenLog, electionId: string): boolean =>
  log
    .ofConcept(key(ANCHOR))
    .filter((r) => (r.body as AnchorBody).election === electionId)
    .every((r) => (r.body as AnchorBody).setHash === finalSetHash(log, electionId));
