/**
 * The law kit: a spec is a law with its quantifiers written down (risav.dev/specs-as-laws), and a
 * law is checked by seeded property tests. `forAll(gen, law, { seed, runs })` draws from a seeded
 * Mulberry32 generator, so a failure replays from its seed, and shrinks an array input to the
 * smallest prefix-free subset that still fails.
 *
 * Generators draw from small sets so ties, duplicates and races come up often.
 *
 * The laws here are the ones ADR-41 and ADR-37 §15 name: merges are joins, folds ignore order and
 * duplicates, the log only grows, a sealed version stays live, translations commute with views, and
 * every door gives the same answer.
 *
 * @module
 */

import type { Merge } from './archetype';
import type { Rec } from './macer';
import { PenLog } from './log';
import { fold, jsonEquals, read, type Model, type View } from './model';
import { condenseApart, condenseDeliveries, coordination, type Condenser } from './cond';
import { commutes, getPut, injective, putGet, translateLog, type Translation } from './nat';

// Random numbers.

/** Mulberry32: a small, seeded 32-bit generator. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A generator: draws a value from a seeded source of numbers in [0, 1). */
export type Gen<T> = (rand: () => number) => T;

/** Small generators to build a law's inputs from. */
export const gen = {
  int:
    (lo: number, hi: number): Gen<number> =>
    (r) =>
      lo + Math.floor(r() * (hi - lo + 1)),
  pick:
    <T>(xs: readonly T[]): Gen<T> =>
    (r) => {
      if (xs.length === 0) throw new Error('gen.pick: nothing to pick');
      return xs[Math.floor(r() * xs.length)] as T;
    },
  array:
    <T>(g: Gen<T>, max: number): Gen<T[]> =>
    (r) =>
      Array.from({ length: Math.floor(r() * (max + 1)) }, () => g(r)),
  tuple:
    <A, B>(ga: Gen<A>, gb: Gen<B>): Gen<[A, B]> =>
    (r) => [ga(r), gb(r)],
  /** A permutation of `xs`, with some elements repeated, as a network delivers them. */
  deliveries:
    <T>(xs: readonly T[]): Gen<T[]> =>
    (r) => {
      const out = [...xs, ...xs.filter(() => r() < 0.3)];
      for (let i = out.length - 1; i > 0; i--) {
        const j = Math.floor(r() * (i + 1));
        [out[i], out[j]] = [out[j] as T, out[i] as T];
      }
      return out;
    },
};

// Running a law.

/** How a law is run: the seed and the number of runs. */
export interface Options {
  readonly seed?: number;
  readonly runs?: number;
}

/** Thrown when a law fails: the law, the seed and run to replay it, and the smallest failing input found. */
export class LawFailure extends Error {
  override readonly name = 'LawFailure';
  constructor(
    readonly law: string,
    readonly seed: number,
    readonly run: number,
    readonly counterexample: unknown,
  ) {
    super(`${law} failed on run ${run} (seed ${seed}): ${safeJson(counterexample)}`);
  }
}

const safeJson = (x: unknown): string => {
  try {
    return JSON.stringify(x, (_k, v) => (v instanceof Set ? [...v] : v));
  } catch {
    return String(x);
  }
};

/**
 * Checks `law` on `runs` inputs drawn from `g` with `seed`. Throws `LawFailure` with the smallest
 * failing input found. Returns the number of runs on success.
 */
export function forAll<T>(
  name: string,
  g: Gen<T>,
  law: (x: T) => boolean,
  options: Options = {},
): number {
  const seed = options.seed ?? 1;
  const runs = options.runs ?? 200;
  const rand = mulberry32(seed);
  for (let i = 0; i < runs; i++) {
    const x = g(rand);
    if (!holds(law, x)) throw new LawFailure(name, seed, i, shrink(law, x));
  }
  return runs;
}

const holds = <T>(law: (x: T) => boolean, x: T): boolean => {
  try {
    return law(x);
  } catch {
    return false;
  }
};

/** Shrinks an array input by dropping elements while the law still fails; other inputs are kept. */
function shrink<T>(law: (x: T) => boolean, x: T): T {
  if (!Array.isArray(x)) return x;
  let cur = x as unknown[];
  let progress = true;
  while (progress) {
    progress = false;
    for (let i = 0; i < cur.length; i++) {
      const smaller = [...cur.slice(0, i), ...cur.slice(i + 1)];
      if (!holds(law, smaller as T)) {
        cur = smaller;
        progress = true;
        break;
      }
    }
  }
  return cur as T;
}

// The laws.

/** A merge is what it claims: associative always; commutative and idempotent when it says so. */
export function mergeLaws<T>(name: string, m: Merge<T>, g: Gen<T>, options?: Options): void {
  const eq = m.equals ?? jsonEquals;
  forAll(
    `${name}: associative`,
    gen.tuple(gen.tuple(g, g), g),
    ([[a, b], c]) => eq(m.combine(m.combine(a, b), c), m.combine(a, m.combine(b, c))),
    options,
  );
  forAll(
    `${name}: identity`,
    g,
    (a) => eq(m.combine(m.empty, a), a) && eq(m.combine(a, m.empty), a),
    options,
  );
  if (m.commutative)
    forAll(
      `${name}: commutative`,
      gen.tuple(g, g),
      ([a, b]) => eq(m.combine(a, b), m.combine(b, a)),
      options,
    );
  if (m.idempotent) forAll(`${name}: idempotent`, g, (a) => eq(m.combine(a, a), a), options);
}

/**
 * Order and duplicates do not matter (`fold_perm`, `fold_dup`; `recv_fold`): reading the records of
 * a log in any delivery order, with repeats, reaches the state of reading the log once. Holds for a
 * monotone model that ignores a record it already read; the kit checks the claim.
 */
export function orderFree<S, B>(m: Model<S, B>, logs: Gen<PenLog<B>>, options?: Options): void {
  forAll(
    `${m.name}: order and duplicates do not matter`,
    (r) => {
      const log = logs(r);
      return { log, delivered: gen.deliveries(log.records())(r) };
    },
    ({ log, delivered }) =>
      jsonEquals(fold(m, uniqueById(delivered)), fold(m, log.records())) &&
      jsonEquals(fold(m, delivered), fold(m, log.records())),
    options,
  );
}

const uniqueById = <B>(rs: readonly Rec<B>[]): Rec<B>[] => {
  const seen = new Set<string>();
  return rs.filter((r) => (seen.has(r.id) ? false : (seen.add(r.id), true)));
};

/** Pen only (ADR-37 §15, T1): every append and merge keeps every record the log held. */
export function penLaw<B>(logs: Gen<PenLog<B>>, records: Gen<Rec<B>[]>, options?: Options): void {
  forAll(
    'pen only: the log only grows',
    gen.tuple(gen.tuple(logs, logs), records),
    ([[a, b], rs]) => {
      let grown = a;
      try {
        grown = a.appendAll(rs);
      } catch {
        return true; // a conflicting id is refused, and nothing changed
      }
      return (
        a.within(grown) &&
        a.within(a.merge(b)) &&
        b.within(a.merge(b)) &&
        jsonEquals(a.merge(b).records(), b.merge(a).records())
      );
    },
    options,
  );
}

/** A view is monotone along log growth: a bigger log never takes an answer back. */
export function monotoneView<T, B>(
  v: View<T, B>,
  leq: (a: T, b: T) => boolean,
  logs: Gen<PenLog<B>>,
  options?: Options,
): void {
  forAll(
    `${v.name}: monotone`,
    gen.tuple(logs, logs),
    ([a, b]) => leq(read(v, a), read(v, a.merge(b))),
    options,
  );
}

/** A translation commutes with a pair of views on every log (ADR-41 §5). */
export function naturality<A, B, X, Y>(
  t: Translation<A, B>,
  before: View<X, A>,
  after: View<Y, B>,
  mapAnswer: (x: X) => Y,
  logs: Gen<PenLog<A>>,
  options?: Options,
): void {
  forAll(
    `${t.name}: commutes with ${before.name}`,
    logs,
    (log) => commutes(t, before, after, mapAnswer, log),
    options,
  );
}

/**
 * A co-signed translation is a well-behaved lens on logs (ADR-37 §12, L2): GetPut on every log, and
 * PutGet on every view read from a log, put over any other log.
 */
export function lensLaws<A, B>(
  t: Translation<A, B>,
  logs: Gen<PenLog<A>>,
  options?: Options,
): void {
  forAll(`${t.name}: GetPut`, logs, (log) => getPut(t, log), options);
  forAll(
    `${t.name}: PutGet`,
    gen.tuple(logs, logs),
    ([source, over]) => putGet(t, translateLog(t, source), over),
    options,
  );
}

/** A read-only translation keeps records apart: distinct records stay distinct once translated. */
export function injectiveLaw<A, B>(
  t: Translation<A, B>,
  logs: Gen<PenLog<A>>,
  options?: Options,
): void {
  forAll(`${t.name}: injective`, logs, (log) => injective(t, log), options);
}

/**
 * A condenser is what its merge claims (MA's COND): the merge laws hold; unless it waits for a seal,
 * any delivery order with repeats gives the log's answer; and any split of the log, condensed apart
 * and combined, gives it too.
 */
export function condenserLaws<A, B>(
  c: Condenser<A, B>,
  values: Gen<A>,
  logs: Gen<PenLog<B>>,
  options?: Options,
): void {
  mergeLaws(c.name, c.merge, values, options);
  if (coordination(c) === 'sealed') return;
  const eq = c.equals ?? jsonEquals;
  forAll(
    `${c.name}: order and repeats do not matter`,
    (r) => {
      const log = logs(r);
      return { log, delivered: gen.deliveries(log.records())(r) };
    },
    ({ log, delivered }) => eq(condenseDeliveries(c, delivered), read(c, log)),
    options,
  );
  forAll(
    `${c.name}: condensed apart and combined, a split gives the whole`,
    gen.tuple(logs, logs),
    ([a, b]) => eq(condenseApart(c, a, b), read(c, a.merge(b))),
    options,
  );
}

/**
 * Doors (ADR-36): every entry point gives the same answer for the same input. `doors` maps a door's
 * name to its function; the first is the reference.
 */
export function doors<I, O>(
  name: string,
  entries: Readonly<Record<string, (input: I) => O>>,
  inputs: Gen<I>,
  options?: Options & { readonly equals?: (a: O, b: O) => boolean },
): void {
  const eq = options?.equals ?? jsonEquals;
  const list = Object.entries(entries);
  const first = list[0];
  if (!first) throw new Error('doors: name at least one door');
  forAll(
    `${name}: every door agrees`,
    inputs,
    (x) => {
      const want = first[1](x);
      return list.every(([, f]) => eq(f(x), want));
    },
    options,
  );
}
