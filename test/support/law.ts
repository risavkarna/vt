/**
 * `forAll` for laws whose check is asynchronous (a call through a door is). Same contract as
 * `@cosys/meta`'s `forAll`: inputs drawn from a seeded Mulberry32 generator, a failure throws
 * `LawFailure` with the seed, the run and the input, so it replays from its seed. No shrinking:
 * the inputs here are single calls.
 *
 * @module
 */

import { LawFailure, mulberry32, type Gen } from '@cosys/meta';
import { test } from 'vitest';

export async function forAllAsync<T>(
  name: string,
  g: Gen<T>,
  law: (x: T) => Promise<boolean>,
  options: { readonly seed?: number; readonly runs?: number } = {},
): Promise<number> {
  const seed = options.seed ?? 1;
  const runs = options.runs ?? 50;
  const rand = mulberry32(seed);
  for (let i = 0; i < runs; i++) {
    const x = g(rand);
    let ok: boolean;
    try {
      ok = await law(x);
    } catch {
      ok = false;
    }
    if (!ok) throw new LawFailure(name, seed, i, x);
  }
  return runs;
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
