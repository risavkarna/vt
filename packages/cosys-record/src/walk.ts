/**
 * **A walk over `entry_refs`, parameterised by a semiring** (ADR-27 §10.2; PLAN M28-7). One
 * traversal answers what several pieces of code answer separately: does an output reach a sign
 * (Boolean), how far is it (min-plus), by how many paths (counting), and from which inputs
 * (why-provenance). Each answer is the semiring sum, over every path from `start` to a node
 * `isTarget` accepts, of the product of the path's edge weights.
 *
 * ADR-23 §6 holds: a walk is a read. This is the TypeScript half, over an incidence list a caller
 * reads from `entry_refs`; the Rust half and SOMA's DataFusion plan come with the SOMA work.
 */

/** A semiring: `plus` and `times` with their identities; `equals` decides when a walk has settled. */
export interface Semiring<T> {
  readonly zero: T;
  readonly one: T;
  plus(a: T, b: T): T;
  times(a: T, b: T): T;
  equals(a: T, b: T): boolean;
  /** `x ⊕ x = x`: a walk over it settles once nothing changes, without a hop bound. */
  readonly idempotent: boolean;
}

/** Does it reach: or, and. */
export const BOOLEAN: Semiring<boolean> = {
  zero: false,
  one: true,
  plus: (a, b) => a || b,
  times: (a, b) => a && b,
  equals: (a, b) => a === b,
  idempotent: true,
};

/** How far: min, plus. */
export const MIN_PLUS: Semiring<number> = {
  zero: Number.POSITIVE_INFINITY,
  one: 0,
  plus: (a, b) => Math.min(a, b),
  times: (a, b) => a + b,
  equals: (a, b) => a === b,
  idempotent: true,
};

/** How many paths: plus, times. */
export const COUNTING: Semiring<number> = {
  zero: 0,
  one: 1,
  plus: (a, b) => a + b,
  times: (a, b) => a * b,
  equals: (a, b) => a === b,
  idempotent: false,
};

/** A why-provenance value: the alternative sets of inputs that each suffice, kept minimal. */
export type Why = readonly (readonly string[])[];

const canonical = (sets: readonly (readonly string[])[]): Why => {
  const unique = new Map<string, readonly string[]>();
  for (const set of sets) {
    const sorted = [...new Set(set)].sort();
    unique.set(sorted.join('\u0000'), sorted);
  }
  return [...unique.values()].sort((a, b) => (a.join('\u0000') < b.join('\u0000') ? -1 : 1));
};

/** Which inputs: a sum is either set of inputs, a product needs both. */
export const WHY: Semiring<Why> = {
  zero: [],
  one: [[]],
  plus: (a, b) => canonical([...a, ...b]),
  times: (a, b) => canonical(a.flatMap((x) => b.map((y) => [...x, ...y]))),
  equals: (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b)),
  idempotent: true,
};

/** One incidence as the walk reads it: from a row to what it names, in a role. */
export interface Edge {
  readonly from: string;
  readonly to: string;
  readonly role: string;
}

export interface WalkOptions<T> {
  /** The weight of crossing one edge; `one` by default, so a path weighs nothing in particular. */
  readonly weight?: (edge: Edge) => T;
  /** The longest path counted, for a semiring that does not settle on its own. Default 32. */
  readonly maxHops?: number;
}

/**
 * The semiring sum over every path from `start` to a node `isTarget` accepts, of the product of its
 * edges' weights; `start` itself counts as a path of no edges when it is a target.
 *
 * An idempotent semiring runs to a fixed point: each node keeps the sum over the paths found to it
 * so far, and the walk stops when no node's sum changes, which a cycle cannot prevent. Any other
 * (counting) sums the paths hop by hop up to `maxHops`, since around a cycle there are infinitely
 * many.
 */
export function walk<T>(
  semiring: Semiring<T>,
  edges: readonly Edge[],
  start: string,
  isTarget: (node: string) => boolean,
  options: WalkOptions<T> = {},
): T {
  const weight = options.weight ?? (() => semiring.one);
  const maxHops = options.maxHops ?? 32;
  const out = new Map<string, Edge[]>();
  for (const edge of edges) out.set(edge.from, [...(out.get(edge.from) ?? []), edge]);
  const sumOver = (values: Map<string, T>) =>
    [...values].reduce(
      (sum, [node, value]) => (isTarget(node) ? semiring.plus(sum, value) : sum),
      semiring.zero,
    );

  if (semiring.idempotent) {
    const reached = new Map<string, T>([[start, semiring.one]]);
    let changed = [start];
    while (changed.length > 0) {
      const next = new Set<string>();
      for (const node of changed)
        for (const edge of out.get(node) ?? []) {
          const before = reached.get(edge.to) ?? semiring.zero;
          const after = semiring.plus(before, semiring.times(reached.get(node)!, weight(edge)));
          if (!reached.has(edge.to) || !semiring.equals(before, after)) {
            reached.set(edge.to, after);
            next.add(edge.to);
          }
        }
      changed = [...next];
    }
    return sumOver(reached);
  }

  let frontier = new Map<string, T>([[start, semiring.one]]);
  let total = sumOver(frontier);
  for (let hop = 0; hop < maxHops && frontier.size > 0; hop += 1) {
    const next = new Map<string, T>();
    for (const [node, value] of frontier)
      for (const edge of out.get(node) ?? [])
        next.set(
          edge.to,
          semiring.plus(next.get(edge.to) ?? semiring.zero, semiring.times(value, weight(edge))),
        );
    total = semiring.plus(total, sumOver(next));
    frontier = next;
  }
  return total;
}
