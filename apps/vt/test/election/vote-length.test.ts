/**
 * Law F2: a sealed vote does not tell its answer by its length. A block is readable by every member
 * of its pool while voting is still open, so two answers of different length would show in it.
 */

import { PenLog, type Rec } from '@cosys/meta';
import { expect, test } from 'vitest';

import { BALLOT_PROPOSAL, key } from '../../src/concepts';
import { widestVote } from '../../src/election/ballots';
import { openVote, sealVote } from '../../src/election/keys';
import { voteNonce } from '../../src/election/saved-vote';
import { canonicalJson, record } from '../../src/records';
import { EID, GROUP, testSecret } from '../support/election';

const CODES = ['no', 'yes', 'a "quoted" \\ option', 'आशा', 'x'.repeat(200)];
const ballot = record({
  concept: key(BALLOT_PROPOSAL),
  author: 'o1',
  stamp: 1,
  entity: 'ballot',
  body: {
    election: EID,
    ballot: 'b1',
    questions: ['q1', 'q2'].map((code) => ({
      code,
      options: CODES.map((c) => ({ code: c, title: c })),
    })),
  },
}) as Rec;
const pad = widestVote(PenLog.of<unknown>([ballot]), EID, 'b1');
const choice = (a: string, b: string): string =>
  canonicalJson({
    ballotId: 'b1',
    answers: [
      { questionCode: 'q1', optionCodes: [a] },
      { questionCode: 'q2', optionCodes: [b] },
    ],
    nonce: voteNonce(),
  });

test('F2: every pair of answers seals to one length, and opens to what was sealed', () => {
  const secret = testSecret();
  const lengths = new Set<number>();
  for (const a of CODES)
    for (const b of CODES) {
      const c = choice(a, b);
      const sealed = sealVote(GROUP, EID, 'b1', c, pad);
      lengths.add(sealed.length);
      expect(openVote(secret, sealed, EID, 'b1')).toBe(c);
    }
  expect(lengths.size).toBe(1);
  // Unfilled, the same answers show.
  expect(sealVote(GROUP, EID, 'b1', choice('no', 'no')).length).not.toBe(
    sealVote(GROUP, EID, 'b1', choice('yes', 'no')).length,
  );
});

test('an answer the ballot does not offer is not sealed at a length of its own', () => {
  expect(() => sealVote(GROUP, EID, 'b1', choice('y'.repeat(900), 'no'), pad)).toThrow(/longer/);
});
