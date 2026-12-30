/**
 * What an officer's own work on held votes costs as votes accumulate, with no network:
 *
 *   npx tsx scripts/counting-bench.ts 4096 16384 65536
 *
 * For each number of votes held, in blocks of four, it adds one more block at a time, as voting
 * does, and times the two things the officer then does before it can tell a voter that its vote
 * counts: find the blocks to stamp (`daemon/witness.ts`) and
 * judge its block (`daemon/counting.ts`). It prints
 * the median of each. A benchmark script, not a test.
 *
 * @module
 */

import { performance } from 'node:perf_hooks';

import { PenLog, type Rec } from '@cosys/meta';

import { Counting } from '../src/daemon/counting';
import { BlockIndex } from '../src/election/block-index';
import type { BlockBody } from '../src/election/count';
import { createElection } from '../src/election/election';
import { blockRecord, consentRecord } from '../src/election/pool';
import { stampBlock } from '../src/election/witness';

const SIZES = process.argv.slice(2).map(Number);
const SIZE = 4;
const ROUNDS = 9;

const election = createElection('o1', 1, {
  title: 'bench',
  officers: ['o1'],
  officerNeed: 1,
  tsas: ['t1'],
  tsaNeed: 1,
  keyholders: ['k1', 'k2'],
  keyholderNeed: 2,
  ballots: [{ id: 'chair', title: 'Chair', options: ['a', 'b'] }],
  registrationEnds: 2,
  draftsClose: 3,
  castingOpens: 4,
  castingCloses: 1e12,
} as never);
const EID = election.id;

function votes(k: number, at: number): { block: Rec<BlockBody>; consents: Rec[]; stamp: Rec } {
  const voters = Array.from(
    { length: SIZE },
    (_, i) => `v${String(k * SIZE + i).padStart(9, '0')}`,
  );
  const block = blockRecord(EID, 'chair', {
    votes: voters.map((v) => `sealed-${v}`),
    voters,
    author: voters[0] as string,
    stamp: at,
  }) as Rec<BlockBody>;
  return {
    block,
    consents: voters.map((v) => consentRecord(block, v, v, at)),
    stamp: stampBlock('t1', block.id, at),
  };
}

const median = (xs: number[]): number => [...xs].sort((a, b) => a - b)[xs.length >> 1] ?? 0;

console.log('  votes held   find blocks to stamp ms   judge ms');
for (const n of SIZES.length > 0 ? SIZES : [4096, 16384, 65536]) {
  const first: Rec[] = [election];
  for (let k = 0; k < n / SIZE; k++) {
    const v = votes(k, 10 + k);
    first.push(v.block, ...v.consents, v.stamp);
  }
  let log = PenLog.of(first);
  const index = new BlockIndex().add(first);
  const counting = new Counting(
    async () => log,
    async () => index,
  );
  const [sweep, judge]: [number[], number[]] = [[], []];
  // The first read builds what is kept between reads: it is not what a voter waits for.
  await counting.counted(EID, 'chair', ['x']);
  index.toStamp(EID, 't1');
  for (let r = 0; r < ROUNDS; r++) {
    const v = votes(n / SIZE + r, 10 + n / SIZE + r);
    let t = performance.now();
    log = log.appendAll([v.block, ...v.consents]);
    index.add([v.block, ...v.consents]);
    const due = index.toStamp(EID, 't1');
    sweep.push(performance.now() - t);
    if (due.length !== 1) throw new Error(`${String(due.length)} blocks to stamp`);
    t = performance.now();
    log = log.append(v.stamp);
    index.add([v.stamp]);
    const state = await counting.state(EID, v.block.id, v.block.body.voters[0] as string);
    judge.push(performance.now() - t);
    if (state !== 'counts') throw new Error(state);
  }
  console.log(
    `${String(n).padStart(12)}${median(sweep).toFixed(2).padStart(26)}${median(judge).toFixed(2).padStart(11)}`,
  );
}
