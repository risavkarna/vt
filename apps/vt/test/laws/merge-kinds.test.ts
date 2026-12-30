/**
 * Laws B1 and B2: the merge of an algebraic kind is a join, and combining vote sets is a monoid that
 * is a join when the ids are distinct.
 *
 * vt's one algebraic concept is `cosign`: the signatures on a session grow by union, read through
 * `signersOf`. Its monoidal concepts are `final_vote` and `vote_block`: the vote set an election
 * counts is the set of its blocks, combined by the tally fold (`count.ts` `tally`). Both are checked
 * on the production builders and readers, not on hand-made shapes. A new concept of either
 * archetype fails the first test of its block until this file checks its merge too.
 */

import { PenLog, gen, type Gen, type Rec } from '@cosys/meta';
import { expect } from 'vitest';

import {
  AUTHORITY_CONCEPTS,
  DEVICE_CONCEPTS,
  FINAL_VOTE,
  SHARED_CONCEPTS,
  SIGNING_SESSION,
  key,
  voteDraft,
} from '../../src/concepts';
import { formBlocks, tally, type BlockBody } from '../../src/election/count';
import { finalRoll } from '../../src/election/registration';
import { stamp } from '../../src/election/witness';
import type { FinalBody } from '../../src/election/vote';
import { cosignRecord, signersOf } from '../../src/governance/admin';
import { record } from '../../src/records';
import { forAll, keeps } from '../support/law';
import { EID, ELECTION, GROUP, HOLDERS, deviceFor, registered, stamps } from '../support/election';

/** Every concept vt declares: the registries', the per-election drafts, and the final vote, which
 * is in no registry because it lives only in the pool (T9). */
const ALL = [
  ...SHARED_CONCEPTS,
  ...AUTHORITY_CONCEPTS,
  ...DEVICE_CONCEPTS,
  FINAL_VOTE,
  voteDraft({ witnessesNeeded: 1, witnesses: ['t1'] }),
];
const archetype = (a: string): string[] =>
  [...new Set(ALL.filter((c) => c.archetype === a).map((c) => c.name))].sort();

// ── B1: cosign ──────────────────────────────────────────────────────────────────────────────────

const session = (entity: string): Rec =>
  record({
    concept: key(SIGNING_SESSION),
    author: 'o1',
    stamp: 1,
    entity,
    refs: [],
    body: { scope: 'rad' },
  });
const SESSIONS = [session('s1'), session('s2')] as const;
const OFFICERS = ['o1', 'o2', 'o3', 'o4'] as const;

/** A log of cosigns on the two sessions, from a small pool so draws share records. */
const cosigns: Gen<PenLog> = (r) =>
  PenLog.of(
    gen.array(
      (q) =>
        cosignRecord(gen.pick(SESSIONS)(q), gen.pick(OFFICERS)(q), gen.pick([2, 3] as const)(q)),
      6,
    )(r),
  );

/** Who signed each session, as sets: the state the algebraic kind merges. */
const signed = (log: PenLog): string[][] =>
  SESSIONS.map((s) => [...signersOf(log.records(), s)].sort());
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

keeps('B1', 'vt’s algebraic kinds are cosign alone, and its merge is checked here', () => {
  expect(archetype('algebraic')).toEqual(['cosign']);
});

keeps(
  'B1',
  'cosign: merge is commutative, associative and idempotent, and signers of a merge are the union',
  () => {
    forAll(
      'B1 cosign join',
      gen.tuple(gen.tuple(cosigns, cosigns), cosigns),
      ([[a, b], c]) => {
        const union = signed(a).map((xs, i) =>
          [...new Set([...xs, ...(signed(b)[i] as string[])])].sort(),
        );
        return (
          same(signed(a.merge(b)), signed(b.merge(a))) &&
          same(signed(a.merge(b).merge(c)), signed(a.merge(b.merge(c)))) &&
          same(signed(a.merge(a)), signed(a)) &&
          same(signed(a.merge(b)), union)
        );
      },
      { seed: 20261217, runs: 300 },
    );
  },
);

// ── B2: vote sets ───────────────────────────────────────────────────────────────────────────────

const GROUPS = [
  { va: 'asha', vb: 'bimal', vc: 'bimal' },
  { vd: 'asha', ve: 'asha', vf: 'bimal' },
  { vg: 'bimal', vh: 'asha', vi: 'asha' },
] as const;
const VOTERS = GROUPS.flatMap((g) => Object.keys(g));

/** Nine registered voters, polls closed and the key released: every block below counts. */
function counted(): { base: PenLog; roll: readonly string[]; blocks: Rec<BlockBody>[] } {
  let base = registered(VOTERS)
    .append(stamp('t1', EID, 'polls_closed', 30))
    .append(stamp('t2', EID, 'polls_closed', 30));
  for (const h of HOLDERS.slice(0, 2)) base = base.append(h.release(base, 30));
  const roll = finalRoll(base, ELECTION, EID) as readonly string[];
  // One block per group of three: each group pools apart, so the blocks hold distinct voters.
  const blocks = GROUPS.map((g) => {
    const finals = Object.entries(g).map(([v, choice]) => {
      const d = deviceFor(v, choice);
      d.observe(base);
      return d.finalVote('chair', GROUP) as Rec<FinalBody>;
    });
    const formed = formBlocks(finals, ELECTION, EID, roll, ELECTION.castingOpens);
    expect(formed.blocks).toHaveLength(1);
    return formed.blocks[0] as Rec<BlockBody>;
  });
  return { base, roll, blocks };
}

keeps('B2', 'vt’s monoidal kinds are the final vote and the vote block', () => {
  expect(archetype('monoidal')).toEqual(['final_vote', 'vote_block']);
});

keeps(
  'B2',
  'vote sets: combining is associative with the empty set as unit, and a join on distinct ids',
  () => {
    const { base, roll, blocks } = counted();
    // A tally reads a set of records, so it is computed once per distinct set of blocks.
    const seen = new Map<string, Record<string, number>>();
    const counts = (set: readonly Rec<BlockBody>[]): Record<string, number> => {
      const k = [...new Set(set.map((b) => b.id))].sort().join(' ');
      const had = seen.get(k);
      if (had) return had;
      const t = tally(
        base.appendAll(set).appendAll(set.flatMap((b) => stamps(b.id, ELECTION.castingOpens))),
        ELECTION, EID, roll);
      expect(t, 'the tally is open: polls closed and the key released').not.toBeNull();
      expect(t?.excluded).toEqual([]);
      const c = t?.counts.chair as Record<string, number>;
      seen.set(k, c);
      return c;
    };
    const add = (x: Record<string, number>, y: Record<string, number>): Record<string, number> =>
      Object.fromEntries(Object.keys(x).map((k) => [k, (x[k] ?? 0) + (y[k] ?? 0)]));
    const subsets = Array.from({ length: 1 << blocks.length }, (_, m) =>
      blocks.filter((_, i) => m & (1 << i)),
    );

    // The empty vote set is the unit: every option at zero.
    const empty = counts([]);
    expect(empty).toEqual({ asha: 0, bimal: 0 });
    for (const a of subsets) {
      expect(add(counts(a), empty)).toEqual(counts(a));
      for (const b of subsets) {
        const both = counts([...a, ...b]);
        // Combining in either order, and a block counted twice is counted once: a join.
        expect(both).toEqual(counts([...b, ...a]));
        // On disjoint sets the combination adds the counts: the monoid.
        if (a.every((x) => !b.includes(x))) expect(both).toEqual(add(counts(a), counts(b)));
        for (const c of subsets)
          expect(counts([...a, ...b, ...c])).toEqual(counts([...a, ...[...b, ...c]]));
      }
    }
    expect(counts(blocks)).toEqual({ asha: 5, bimal: 4 });
  },
  60_000,
);
