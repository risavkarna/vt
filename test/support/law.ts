/**
 * The two property runners vt's law tests use, and the check that a law test checked something.
 *
 * `forAllAsync` is for laws whose check is asynchronous (a call through a door is). Same contract as
 * `@cosys/meta`'s `forAll`: inputs drawn from a seeded Mulberry32 generator, a failure throws
 * `LawFailure` with the seed, the run and the input, so it replays from its seed. No shrinking: the
 * inputs here are single calls.
 *
 * `forAll` is `@cosys/meta`'s, re-exported through a counter so that a test counting its evidence
 * here sees a synchronous property as evidence too.
 *
 * **Vacuity.** A law test passes when it says nothing and checks nothing: `keeps('X1', 'title',
 * () => {})` is green forever. Every `[LAW]` test in a file that imports this module must, after it
 * passes, have made an assertion or run a property at least once (`afterEach` below refuses one that
 * did neither). Laws kept by a property run are the common case, so the runners count their runs and
 * the counter is what the check reads.
 *
 * @module
 */

import { LawFailure, forAll as metaForAll, mulberry32, type Gen } from '@cosys/meta';
import { afterEach, beforeEach, expect, test } from 'vitest';

/** How many property runs this test has made. Reset before each test, read after it. */
let runs = 0;

/** Whether a test's name is a law test's, which is the law's id in brackets (`keeps` builds it). */
export const isLawTest = (name: string): boolean => /^\[[A-Z]\d{1,2}\] /.test(name);

/**
 * Why a law test with this evidence checks nothing, or null when it checks something. Its evidence
 * is the assertions it made and the property runs it did; a law test with neither passes whatever
 * the code does, which is what this refuses.
 */
export function vacuous(name: string, assertionCalls: number, propertyRuns: number): string | null {
  if (!isLawTest(name)) return null;
  if (assertionCalls > 0 || propertyRuns > 0) return null;
  return `${name} checks nothing: a law test must assert, or run its property with forAll or forAllAsync`;
}

beforeEach(() => {
  runs = 0;
});

afterEach((ctx) => {
  const name = ctx.task.name;
  const why = vacuous(name, expect.getState().assertionCalls, runs);
  if (why !== null) throw new Error(why);
});

export async function forAllAsync<T>(
  name: string,
  g: Gen<T>,
  law: (x: T) => Promise<boolean>,
  options: { readonly seed?: number; readonly runs?: number } = {},
): Promise<number> {
  const seed = options.seed ?? 1;
  const count = options.runs ?? 50;
  const rand = mulberry32(seed);
  for (let i = 0; i < count; i++) {
    runs++;
    const x = g(rand);
    let ok: boolean;
    try {
      ok = await law(x);
    } catch {
      ok = false;
    }
    if (!ok) throw new LawFailure(name, seed, i, x);
  }
  return count;
}

/** `@cosys/meta`'s `forAll`, counted the way `forAllAsync` is. */
export function forAll<T>(
  name: string,
  g: Gen<T>,
  law: (x: T) => boolean,
  options: { readonly seed?: number; readonly runs?: number } = {},
): number {
  const count = metaForAll(name, g, law, options);
  runs += count;
  return count;
}

/**
 * A test that keeps a law: its title starts with the law's id, and the ratchet reads these calls
 * to know which laws have a test (`ratchet.test.ts`).
 */
export const keeps = (
  law: string,
  title: string,
  fn: () => Promise<void> | void,
  timeout?: number,
): void => void test(`[${law}] ${title}`, timeout === undefined ? {} : { timeout }, fn);
