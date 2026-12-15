/**
 * The archetype fixes the merge rule (ADR-37 §3), which is the effect theory's equations
 * (ADR-41 §3): this module gives each archetype's merge as a value with the equations it claims, so
 * a law test can check the claim and a reader can see when a step needs a seal.
 *
 * @module
 */

import type { Archetype } from './macer';

/** A way to combine values, with the equations it claims. */
export interface Merge<T> {
  readonly empty: T;
  readonly combine: (a: T, b: T) => T;
  /** Claims `combine(a, b) = combine(b, a)`. */
  readonly commutative: boolean;
  /** Claims `combine(a, a) = a`. */
  readonly idempotent: boolean;
  /** Equality of values, for the law tests. Defaults to structural JSON equality. */
  readonly equals?: (a: T, b: T) => boolean;
}

/** A join: commutative, associative, idempotent. Applies in any order, any number of times. */
export const isJoin = <T>(m: Merge<T>): boolean => m.commutative && m.idempotent;

// The merges the archetypes name.

/** Algebraic: set union, a join. */
export const unionMerge = <T>(): Merge<ReadonlySet<T>> => ({
  empty: new Set<T>(),
  combine: (a, b) => new Set([...a, ...b]),
  commutative: true,
  idempotent: true,
  equals: (a, b) => a.size === b.size && [...a].every((x) => b.has(x)),
});

/** Algebraic: the maximum of numbers, a join. */
export const maxMerge: Merge<number> = {
  empty: Number.NEGATIVE_INFINITY,
  combine: (a, b) => Math.max(a, b),
  commutative: true,
  idempotent: true,
};

/**
 * Monoidal: a sum. Commutative and associative but not idempotent, so it is applied to a set of
 * records (each counted once by id), never to a stream of deliveries.
 */
export const sumMerge: Merge<number> = {
  empty: 0,
  combine: (a, b) => a + b,
  commutative: true,
  idempotent: false,
};

/**
 * Ephemeral and the version views: the latest by stamp, ties to the higher id. A join on
 * `(stamp, id)` pairs.
 */
export interface Stamped<T> {
  readonly stamp: number;
  readonly id: string;
  readonly value: T;
}
/** The merge that keeps the latest by stamp, ties to the higher id. */
export const latestMerge = <T>(): Merge<Stamped<T> | null> => ({
  empty: null,
  combine: (a, b) => {
    if (!a) return b;
    if (!b) return a;
    if (a.stamp !== b.stamp) return a.stamp > b.stamp ? a : b;
    return a.id >= b.id ? a : b;
  },
  commutative: true,
  idempotent: true,
});

/** What the archetype says about merging and seals (ADR-37 §3), as data. */
export interface ArchetypeRule {
  readonly merges: string;
  /** When a step on a concept of this archetype waits for a seal. */
  readonly sealWhen: string;
  /** Whether merging alone, with no further declaration, is coordination-free. */
  readonly coordinationFree: boolean;
}

/** Each archetype's rule for merging and seals (ADR-37 §3). */
export const ARCHETYPE_RULES: Readonly<Record<Archetype, ArchetypeRule>> = {
  ephemeral: {
    merges: 'expires by itself; renewing is a new record',
    sealWhen: 'never for expiry',
    coordinationFree: true,
  },
  numerical: {
    merges: 'never merged: each reading is its own record; units convert by table',
    sealWhen: 'never',
    coordinationFree: true,
  },
  monoidal: {
    merges: 'combined in any order when the operation is commutative',
    sealWhen: 'a bound must hold, such as a balance staying at zero or above',
    coordinationFree: false,
  },
  categorical: {
    merges: 'arrows extend a path; paths declared equal merge in any order',
    sealWhen:
      'two authors apply different arrows from one object with no equation making them agree',
    coordinationFree: false,
  },
  algebraic: {
    merges: 'through its operation when that is commutative and idempotent',
    sealWhen: 'its operation depends on order',
    coordinationFree: false,
  },
};

/**
 * Whether a step on this archetype needs a seal, given what the concept declares. A monoidal step
 * with no bound, a categorical step whose competing arrows have an equation, and an algebraic step
 * whose operation is a join all run without one.
 */
export function needsSeal(
  archetype: Archetype,
  declared: { bound?: boolean; competingArrowsAgree?: boolean; operationIsJoin?: boolean } = {},
): boolean {
  switch (archetype) {
    case 'ephemeral':
    case 'numerical':
      return false;
    case 'monoidal':
      return declared.bound === true;
    case 'categorical':
      return declared.competingArrowsAgree !== true;
    case 'algebraic':
      return declared.operationIsJoin !== true;
  }
}
