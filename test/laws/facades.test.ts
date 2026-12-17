/**
 * Law D2: for every composite, outsiders verify one facade. AdminSignature (a quorum of officers per
 * scope) is kept in `test/governance/admin.test.ts`, where its fixture lives. This file keeps the
 * other two:
 *
 * - **ElectionKey** (`electionKey`): the key is there only when every keyholder of the attempt took
 *   each step and stated the same key, and none dissents. Take any one keyholder's record of any
 *   step away and the facade answers no key; let one keyholder state a different key and the
 *   ceremony fails.
 * - **VoteBlock** (`resultsOf`): a block counts only when every member's consent is held. For every
 *   subset of a block's consents, the block counts exactly when the subset is all of them.
 */

import { PenLog, type Rec } from '@cosys/meta';
import { expect } from 'vitest';

import {
  DKG_ACK,
  DKG_COMMIT,
  DKG_COMMITMENT,
  DKG_RESULT,
  DKG_SHARE,
  ELECTION_KEY,
  VOTE_BLOCK,
  key,
} from '../../src/concepts';
import type { BlockBody } from '../../src/election/count';
import { electionKey, keyPhase } from '../../src/election/keys';
import { consentRecord } from '../../src/election/pool';
import { resultsOf } from '../../src/election/results';
import { record } from '../../src/records';
import { keeps } from '../support/law';
import { EID, ELECTION, KEYED, wholeElection } from '../support/election';

const STEPS = [DKG_COMMIT, DKG_COMMITMENT, DKG_SHARE, DKG_ACK, ELECTION_KEY, DKG_RESULT];

keeps('D2', 'ElectionKey: the key is there only when every keyholder took every step', () => {
  const log = KEYED.log;
  expect(electionKey(log, ELECTION, EID)).not.toBeNull();
  let removed = 0;
  for (const k of ELECTION.keyholders)
    for (const c of STEPS) {
      const mine = log.records().filter((r) => r.concept === key(c) && r.author === k);
      if (mine.length === 0) continue;
      removed++;
      const without = PenLog.of(log.records().filter((r) => !mine.includes(r)));
      expect(electionKey(without, ELECTION, EID), `${k} without its ${c.name}`).toBeNull();
    }
  // Every keyholder wrote records of most steps; the loop above is not vacuous.
  expect(removed).toBeGreaterThanOrEqual(ELECTION.keyholders.length * 4);
});

keeps('D2', 'ElectionKey: one keyholder stating a different key fails the ceremony', () => {
  const log = KEYED.log;
  const stated = log.records().filter((r) => r.concept === key(ELECTION_KEY));
  expect(stated.length).toBeGreaterThan(0);
  const one = stated[0] as Rec<{ groupKey: string }>;
  // The same author restating with another group key: a dissent within the attempt.
  const dissent = record({
    ...one,
    stamp: one.stamp + 1,
    body: { ...one.body, groupKey: 'ff'.repeat(32) },
  });
  const p = keyPhase(log.append(dissent), ELECTION, EID);
  expect(p.phase).toBe('failed');
  expect(electionKey(log.append(dissent), ELECTION, EID)).toBeNull();
});

keeps('D2', 'VoteBlock: a block counts exactly when every member’s consent is held', () => {
  const whole = wholeElection({ va: 'asha', vb: 'bimal', vc: 'asha' });
  const block = whole.records().find((r) => r.concept === key(VOTE_BLOCK)) as Rec<BlockBody>;
  const voters = block.body.voters;
  const consents = voters.map((v) => consentRecord(block, v, v, 22));
  const counted = (log: PenLog): number => {
    const r = resultsOf(log, EID);
    if (r.status !== 'tallied') throw new Error(`the fixture is ${r.status}`);
    // Opened, valid or not, against set aside: whether the block counted, not what it held.
    expect(r.totals.valid + r.totals.invalid + r.totals.excluded).toBe(voters.length);
    return r.totals.valid + r.totals.invalid;
  };
  for (let m = 0; m < 1 << consents.length; m++) {
    const held = consents.filter((_, i) => m & (1 << i));
    const n = counted(whole.appendAll(held));
    expect(n, `${held.length} of ${consents.length} consents`).toBe(
      held.length === consents.length ? voters.length : 0,
    );
  }
});
