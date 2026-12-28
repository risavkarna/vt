/**
 * The TSAs an election declared, read from the log's index of concepts: every ticket and vote a
 * door checks reads them, so a pass over the whole log for each made a voter wait longer the more
 * voters there were (2026-12-28, 12.5 ms a check at 8,192 voters).
 */

import { PenLog, type Rec } from '@cosys/meta';
import { expect, test, vi } from 'vitest';

import { declareWitness, declaredWitnesses, type WitnessBody } from '../../src/election/witness';
import { record } from '../../src/records';

const other = (stamp: number): Rec =>
  record({ concept: 'other', author: 'o', stamp, entity: `other/${String(stamp)}`, body: { stamp } });
const body = (election: string, tsa: string, key: string): WitnessBody => ({ election, tsa, key });

test('the first declaration of each TSA counts, for its own election, in whatever order they arrive', () => {
  const proposal = other(1);
  const declared: Rec[] = [
    declareWitness('o', proposal, body('e1', 'tsa-a', '01'), 2),
    declareWitness('o', proposal, body('e1', 'tsa-b', '02'), 3),
    declareWitness('o', proposal, body('e1', 'tsa-a', '03'), 4),
    declareWitness('o', proposal, body('e2', 'tsa-c', '04'), 5),
  ];
  for (const order of [declared, [...declared].reverse()]) {
    let log = PenLog.of([proposal]);
    for (const r of order) log = log.append(r);
    expect(declaredWitnesses(log, 'e1').map((w) => w.key)).toEqual(['01', '02']);
    expect(declaredWitnesses(log, 'e2').map((w) => w.key)).toEqual(['04']);
  }
});

test('reading them after a record arrives does not pass over the whole log again', () => {
  const proposal = other(1);
  let log = PenLog.of<unknown>([proposal, declareWitness('o', proposal, body('e1', 'tsa-a', '01'), 2)]);
  declaredWitnesses(log, 'e1');
  const whole = vi.spyOn(PenLog.prototype, 'records');
  try {
    for (let i = 0; i < 5; i++) {
      log = log.append(other(10 + i));
      expect(declaredWitnesses(log, 'e1')).toHaveLength(1);
    }
    expect(whole).not.toHaveBeenCalled();
  } finally {
    whole.mockRestore();
  }
});
