/**
 * The vote context a voter's `eligibility` reads (upstream `toVoterBallot`, `resolveVoteSelections`
 * and `selectionsForChoiceIndex`, read at a8b3835): offices from confirmed ballots, a choice index as
 * selections, and selections checked against the offices.
 */

import { expect, test } from 'vitest';

import type { BallotProposalBody } from '../../src/election/ballots';
import {
  officesOf,
  resolveSelections,
  selectionsForChoiceIndex,
} from '../../src/election/vote-context';

const ballot = (id: string, codes: readonly string[]): BallotProposalBody => ({
  election: 'election-1',
  ballot: id,
  description: '',
  districts: [],
  submitterSigned: false,
  questions: codes.map((code, sequence) => ({
    code,
    title: code,
    instructions: '',
    sequence,
    options: [
      { code: 'a', title: 'A' },
      { code: 'b', title: 'B' },
      { code: 'c', title: 'C' },
    ],
  })),
});

test('offices come ballot by ballot, by id, each question in sequence', () => {
  const offices = officesOf([ballot('b2', ['q1']), ballot('b1', ['mayor', 'council'])]);
  expect(offices.map((o) => o.id)).toEqual(['b1:mayor', 'b1:council', 'b2:q1']);
  expect(offices[0]?.candidates.map((c) => c.id)).toEqual([
    'b1:mayor:a',
    'b1:mayor:b',
    'b1:mayor:c',
  ]);
});

test('choice index n picks candidate n modulo the candidates of every office', () => {
  const offices = officesOf([ballot('b1', ['mayor', 'council'])]);
  expect(selectionsForChoiceIndex(offices, 4)).toEqual({
    'b1:mayor': ['b1:mayor:b'],
    'b1:council': ['b1:council:b'],
  });
  expect(resolveSelections(offices, selectionsForChoiceIndex(offices, 0))).toEqual({ ok: true });
});

test('selections: an office not on the ballot is ignored, a bad entry and a blank one refuse', () => {
  const offices = officesOf([ballot('b1', ['mayor', 'council'])]);
  const all = { 'b1:mayor': ['b1:mayor:a'], 'b1:council': ['b1:council:c'] };
  expect(resolveSelections(offices, { ...all, 'b9:x': ['nope'] })).toEqual({ ok: true });
  expect(resolveSelections(offices, { ...all, 'b1:mayor': ['b1:mayor:z'] })).toMatchObject({
    ok: false,
    reason: 'selection-invalid',
    questions: [{ officeId: 'b1:mayor', ballotId: 'b1', questionCode: 'mayor' }],
  });
  expect(
    resolveSelections(offices, { ...all, 'b1:mayor': ['b1:mayor:a', 'b1:mayor:b'] }),
  ).toMatchObject({ ok: false, reason: 'selection-invalid' });
  expect(resolveSelections(offices, { 'b1:mayor': ['b1:mayor:a'] })).toMatchObject({
    ok: false,
    reason: 'required-unanswered',
    questions: [{ officeId: 'b1:council' }],
  });
});
