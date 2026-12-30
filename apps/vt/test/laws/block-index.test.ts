/**
 * The officer's index of which blocks count (ADR-0005, amendment of 2026-12-30) says what
 * `judgeBlocks` says over the same records, after every batch, whatever order they arrive in.
 */

import { PenLog, gen, mulberry32, type Rec } from '@cosys/meta';
import { expect } from 'vitest';

import { ASSOCIATION, RETRACTION, key } from '../../src/concepts';
import { BlockIndex } from '../../src/election/block-index';
import type { BlockBody } from '../../src/election/count';
import { judgeBlocks, wholeness } from '../../src/election/countable';
import { blockRecord, consentRecord } from '../../src/election/pool';
import { stamp, stampBlock, unstampedBlocks, witnessedAt } from '../../src/election/witness';
import { userIdOf } from '../../src/governance/found';
import { record } from '../../src/records';
import { EID, ELECTION, e } from '../support/election';
import { formed } from '../support/formed';
import { forAll, keeps } from '../support/law';

const VOTERS = ['v1', 'v2', 'v3', 'v4', 'v5', 'v6', 'v7', 'v8'];
const BALLOTS = ['chair', 'board'];

/** An election's records drawn at random: few voters, so blocks often share one, and few times. */
function drawn(rand: () => number): Rec[] {
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)] as T;
  const int = (lo: number, hi: number): number => lo + Math.floor(rand() * (hi - lo + 1));
  const out: Rec[] = [];
  const devices = new Map<string, string[]>();
  const associations: Rec[] = [];
  for (const v of VOTERS)
    for (let d = 0; d < int(0, 2); d++) {
      const deviceKey = `${v}-${String(d)}`;
      const over = associations.filter((a) => (a.body as { registrant: string }).registrant === v);
      const a = record({
        concept: key(ASSOCIATION),
        author: 'o1',
        stamp: int(1, 28),
        entity: `assoc/${EID}/${deviceKey}`,
        refs:
          over.length > 0 && rand() < 0.5 ? [{ role: 'supersedes', target: pick(over).id }] : [],
        body: { registrant: v, deviceKey },
      });
      associations.push(a);
      devices.set(v, [...(devices.get(v) ?? []), userIdOf(deviceKey)]);
    }
  const removable = [...associations, e];
  for (let i = 0; i < int(0, 3); i++)
    out.push(
      record({
        concept: key(RETRACTION),
        author: 'o1',
        stamp: int(5, 32),
        entity: `retraction/${String(i)}`,
        refs: [{ role: 'retracts', target: pick(removable).id }],
        body: {},
      }),
    );
  for (let i = 0; i < int(1, 8); i++) {
    const voters = VOTERS.filter(() => rand() < 0.35);
    if (voters.length === 0) continue;
    const at = int(18, 32);
    const b = blockRecord(
      rand() < 0.1 ? 'another' : EID,
      pick(BALLOTS),
      formed(
        voters.map((voter) => ({ vote: `${voter}-${String(i)}`, voter })),
        voters[0] as string,
        at,
      ),
    ) as Rec<BlockBody>;
    out.push(b);
    for (const v of voters)
      if (rand() < 0.93) out.push(consentRecord(b, v, pick([v, v, ...(devices.get(v) ?? [])]), at));
    for (const t of ['t1', 't2', 't3', 'stranger'])
      if (rand() < 0.75) out.push(stampBlock(t, b.id, int(20, 31)));
  }
  for (const t of ['t1', 't2', 't3'])
    if (rand() < 0.3) out.push(stamp(t, EID, 'polls_closed', int(25, 31)));
  out.push(...associations);
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j] as Rec, out[i] as Rec];
  }
  return out;
}

keeps(
  'E4',
  'the index an officer keeps judges every block as a reading of the whole log does',
  () => {
    const seen = new Set<string>();
    const runs = forAll(
      'index = judgeBlocks, after every batch',
      gen.int(1, 1_000_000),
      (seed) => {
        const rand = mulberry32(seed);
        const records = drawn(rand);
        const index = new BlockIndex();
        let log = PenLog.of<unknown>([e]);
        for (let i = 0; i < records.length;) {
          const batch = records.slice(i, (i += 1 + Math.floor(rand() * 6)));
          log = log.appendAll(batch);
          // A record handed over twice is taken once.
          index.add(batch).add(batch.slice(0, 1));
          const closed = witnessedAt(log, ELECTION, EID, 'polls_closed') ?? ELECTION.castingCloses;
          const judged = judgeBlocks(log, ELECTION, EID, Math.min(closed, ELECTION.castingCloses));
          for (const { block, state } of judged) {
            seen.add(state);
            if (index.state(ELECTION, EID, block.id) !== state) return false;
          }
          for (const ballot of BALLOTS)
            for (const v of VOTERS) {
              const counts = judged.some(
                (j) =>
                  j.state === 'counts' &&
                  j.block.body.ballot === ballot &&
                  j.block.body.voters.includes(v),
              );
              if (index.counted(ELECTION, EID, ballot, v) !== counts) return false;
            }
          const whole = wholeness(log, EID);
          for (const t of ['t1', 't2']) {
            const due = unstampedBlocks(log, EID, t).filter((id) =>
              whole(log.get(id) as Rec<BlockBody>, Infinity),
            );
            if (JSON.stringify(index.toStamp(EID, t)) !== JSON.stringify(due)) return false;
          }
        }
        return true;
      },
      { runs: 600 },
    );
    expect(runs).toBe(600);
    // The draw reaches every state, so the comparison above is of each.
    expect([...seen].sort()).toEqual(['counts', 'incomplete', 'late', 'unwitnessed', 'void']);
  },
);
