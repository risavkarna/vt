/**
 * The election's results as every peer reads them (plan track 6; laws F1 to F5, F8, E5).
 *
 * Upstream's `ElectionResultsEngine.getElectionResults`, over the records a peer holds: no results
 * before k keyholders have released good shares (`awaiting-keys`), then a fold over the vote
 * blocks of the election that count. `countable.ts` says which: whole, witnessed before the close,
 * and no voter counted already; the votes of any other block are excluded. A vote that does not
 * open, or opens to no answers, is invalid. Once a quorum of officers has sealed a list of blocks,
 * the count is over that list, whatever arrives after (law E7).
 *
 * The roots are vt's own: `blockRoot` hashes the sorted ids of the blocks read, and `tallyRoot`
 * hashes the election, the block root and the histogram. A published tally is an officer's
 * RESULT_SEAL on that root.
 *
 * @module
 */

import type { PenLog, Rec } from '@cosys/meta';

import { KEY_RELEASE, RESULT_SEAL, key } from '../concepts';
import { canonicalJson, sha256 } from '../records';
import { judgeBlocks, removalIds, sealedList, soundIn } from './countable';
import { electionIn } from './election';
import { identifierOf, openVotes, releasedSecret } from './keys';
import { witnessedAt } from './witness';

/** One answer of an opened vote, as the voter's cast saved it. */
export interface Answer {
  readonly questionCode: string;
  readonly optionCodes: readonly string[];
}

/** A vote that opened, with its ballot. */
export interface Opened {
  readonly ballotId: string;
  readonly answers: readonly Answer[];
}

export interface BallotCount {
  readonly ballotId: string;
  readonly votes: number;
  readonly valid: number;
  readonly invalid: number;
  readonly excluded: number;
}

export type Results =
  | { readonly status: 'no-election'; readonly electionId: string }
  | {
      readonly status: 'awaiting-keys';
      readonly electionId: string;
      readonly releasedCount: number;
    }
  | {
      readonly status: 'tallied';
      readonly electionId: string;
      readonly revision: number;
      /** How many blocks count. */
      readonly blockCount: number;
      /** The blocks that count, by id, sorted, and the device removals taken into account. */
      readonly blocks: readonly string[];
      readonly removals: readonly string[];
      readonly totals: {
        readonly valid: number;
        readonly invalid: number;
        readonly excluded: number;
      };
      readonly ballots: readonly BallotCount[];
      /** `<ballot>/<question>/<option>` to its count, for options chosen at least once. */
      readonly counts: ReadonlyMap<string, number>;
      readonly opened: readonly Opened[];
      readonly blockRoot: string;
      readonly tallyRoot: string;
    };

const bodyOf = (r: Rec): Record<string, unknown> => r.body as Record<string, unknown>;

/** The keyholders whose released shares are good: their identifier is their own. */
export function goodReleasers(log: PenLog, electionId: string): Set<string> {
  return new Set(
    log
      .ofConcept(key(KEY_RELEASE))
      .filter(
        (r) =>
          bodyOf(r).election === electionId &&
          (bodyOf(r).share as { identifier?: unknown } | undefined)?.identifier ===
            identifierOf(r.author),
      )
      .map((r) => r.author),
  );
}

/** The answers a vote's choice text holds, or `null` when it holds none in shape. */
function answersOf(choice: string): Answer[] | null {
  try {
    const v = JSON.parse(choice) as { answers?: unknown };
    if (!Array.isArray(v.answers) || v.answers.length === 0) return null;
    const out: Answer[] = [];
    for (const a of v.answers as unknown[]) {
      const x = a as { questionCode?: unknown; optionCodes?: unknown };
      if (typeof x.questionCode !== 'string' || !Array.isArray(x.optionCodes)) return null;
      if (!x.optionCodes.every((c): c is string => typeof c === 'string')) return null;
      out.push({ questionCode: x.questionCode, optionCodes: [...x.optionCodes].sort() });
    }
    return out.sort((a, b) => (a.questionCode < b.questionCode ? -1 : 1));
  } catch {
    return null;
  }
}

/** The election's results from the records held, read-only. */
export function resultsOf(log: PenLog, electionId: string): Results {
  const e = electionIn(log, electionId);
  if (!e) return { status: 'no-election', electionId };
  const releasers = goodReleasers(log, electionId);
  const secret = releasers.size >= e.keyholderNeed ? releasedSecret(log, e, electionId) : null;
  if (!secret) return { status: 'awaiting-keys', electionId, releasedCount: releasers.size };
  const sealed = sealedList(log, e, electionId);
  const closedAt = witnessedAt(log, e, electionId, 'polls_closed');
  const cutoff = closedAt === null ? e.castingCloses : Math.min(closedAt, e.castingCloses);
  try {
    // Once a quorum of officers sealed a list, its blocks and no others; before that, every block
    // held, judged by its consents and its witnesses (`countable.ts`).
    const judged = sealed
      ? soundIn(sealed, log, e, electionId)
      : judgeBlocks(log, e, electionId, cutoff);
    const blocks = judged
      .filter((x) => x.state === 'counts')
      .map((x) => x.block)
      .sort((x, y) => (x.id < y.id ? -1 : 1));
    const removals = sealed ? sealed.removals : removalIds(log);
    const ballots = new Map<
      string,
      { votes: number; valid: number; invalid: number; excluded: number }
    >();
    const counts = new Map<string, number>();
    const opened: Opened[] = [];
    for (const r of blocks) {
      const b = r.body;
      const row = ballots.get(b.ballot) ?? { votes: 0, valid: 0, invalid: 0, excluded: 0 };
      ballots.set(b.ballot, row);
      row.votes += b.votes.length;
      const choices = openVotes(secret, b.votes, electionId, b.ballot);
      for (const choice of choices) {
        const answers = choice === null ? null : answersOf(choice);
        if (!answers) {
          row.invalid++;
          continue;
        }
        row.valid++;
        opened.push({ ballotId: b.ballot, answers });
        for (const a of answers)
          for (const c of a.optionCodes) {
            const k = `${b.ballot}/${a.questionCode}/${c}`;
            counts.set(k, (counts.get(k) ?? 0) + 1);
          }
      }
    }
    // The root is over what counts: what was left out grows as late blocks arrive.
    const histogram = [...counts.entries()].sort(([a], [b]) => (a < b ? -1 : 1));
    const sums = [...ballots.entries()]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([ballotId, r]) => [ballotId, r.valid, r.invalid]);
    const blockRoot = sha256(canonicalJson(blocks.map((r) => r.id)));
    const tallyRoot = sha256(
      canonicalJson({ election: electionId, revision: 0, blockRoot, ballots: sums, histogram }),
    );
    for (const { block, state } of judged) {
      if (state === 'counts') continue;
      const row = ballots.get(block.body.ballot) ?? { votes: 0, valid: 0, invalid: 0, excluded: 0 };
      ballots.set(block.body.ballot, row);
      row.votes += block.body.votes.length;
      row.excluded += block.body.votes.length;
    }
    const rows: BallotCount[] = [...ballots.entries()]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([ballotId, r]) => ({ ballotId, ...r }));
    const totals = rows.reduce(
      (t, r) => ({
        valid: t.valid + r.valid,
        invalid: t.invalid + r.invalid,
        excluded: t.excluded + r.excluded,
      }),
      { valid: 0, invalid: 0, excluded: 0 },
    );
    return {
      status: 'tallied',
      electionId,
      // Upstream numbers an election's first revision 0, and a daemon election has one.
      revision: 0,
      blockCount: blocks.length,
      blocks: blocks.map((r) => r.id),
      removals,
      totals,
      ballots: rows,
      counts,
      opened,
      blockRoot,
      tallyRoot,
    };
  } finally {
    secret.fill(0);
  }
}

/** The sorted per-option counts, with no option named (upstream's `countsMultiset`). */
export const countsMultiset = (r: Extract<Results, { status: 'tallied' }>): number[] =>
  [...r.counts.values()].sort((a, b) => a - b);

/** The officers' seals on this election's tally, oldest first. */
export const sealsOf = (log: PenLog, electionId: string): Rec[] =>
  log
    .ofConcept(key(RESULT_SEAL))
    .filter((r) => bodyOf(r).election === electionId)
    .sort((a, b) => a.stamp - b.stamp || (a.id < b.id ? -1 : 1));

/** Upstream's publication flags: a seal found, signed (every held record is), and on this root. */
export function publication(
  log: PenLog,
  r: Extract<Results, { status: 'tallied' }>,
): { found: boolean; signatureValid: boolean; treeOk: boolean; matchesRecomputed: boolean } {
  const seal = sealsOf(log, r.electionId)[0];
  if (!seal)
    return { found: false, signatureValid: false, treeOk: false, matchesRecomputed: false };
  // A quorum of officers sealed one list, and this peer's count from it gives the root they signed.
  const e = electionIn(log, r.electionId);
  const matches = e !== null && sealedList(log, e, r.electionId)?.root === r.tallyRoot;
  return { found: true, signatureValid: true, treeOk: true, matchesRecomputed: matches };
}

/** The opened set's hash: the opened votes in canonical order, as every peer computes it. */
export const openedSetSha256 = (opened: readonly Opened[]): string =>
  sha256(canonicalJson([...opened].map((o) => canonicalJson(o)).sort()));
