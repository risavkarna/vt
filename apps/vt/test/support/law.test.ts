/**
 * The vacuity rule in `support/law.ts`: a law test whose evidence is nothing is refused.
 *
 * The rule is a pure function so it can be checked here. The hook that applies it to every law test
 * is three lines and was proved by a throwaway probe: a `keeps('Z9', …, () => {})` in a scratch file
 * failed with the message below, and one that asserted passed.
 */

import { expect, test } from 'vitest';

import { forAll, forAllAsync, isLawTest, vacuous } from './law';

test('a law test is one whose title starts with its id in brackets', () => {
  expect(['[A4] x', '[X11] y', '[K2] z'].map(isLawTest)).toEqual([true, true, true]);
  expect(['A4 x', '[law] x', '[] x', 'checks [A4] x'].map(isLawTest)).toEqual([
    false,
    false,
    false,
    false,
  ]);
});

test('a law test with no assertion and no property run checks nothing', () => {
  expect(vacuous('[A4] the store refuses overwrites', 0, 0)).toMatch(/checks nothing/);
  expect(vacuous('[A4] the store refuses overwrites', 0, 0)).toContain('[A4]');
});

test('one assertion, or one property run, is evidence', () => {
  expect(vacuous('[A4] t', 1, 0)).toBeNull();
  expect(vacuous('[A4] t', 0, 1)).toBeNull();
  expect(vacuous('[A4] t', 7, 200)).toBeNull();
});

test('a test that is not a law test is left alone', () => {
  expect(vacuous('a plain test', 0, 0)).toBeNull();
});

test('both runners count their runs, so a property run is evidence', async () => {
  const always = (): number => 1;
  expect(await forAllAsync('counted', always, async () => true, { runs: 3 })).toBe(3);
  expect(forAll('counted', always, () => true, { runs: 4 })).toBe(4);
});
