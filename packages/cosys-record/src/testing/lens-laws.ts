/**
 * **The laws of a lens, as property tests** (ADR-37 §12 as amended 2026-11-28, rules L2 to L4;
 * PLAN M64-1). A test file imports these for each lens it ships; `lenses:check` fails when a
 * registered lens has no test that calls one of them on it.
 *
 * - **Lossless** (L2): `downgrade ∘ upgrade` and `upgrade ∘ downgrade` are both the identity.
 * - **Lossy** (L2): `downgrade ∘ upgrade` is the identity on older payloads (ADR-02 §4's law), and
 *   through `restore` the lens is well behaved in the sense of Foster et al. (2007): GetPut,
 *   `restore(downgrade(n), n) = n`, and PutGet, `downgrade(restore(o, n)) = o`.
 * - **The row keeps its place** (L4): whatever a lens does to a payload, the row it travels in keeps
 *   its id, its device, its times and its `supersedesId` and `targetId`, so the fork rule picks the
 *   same winner at every version.
 * - **Routes agree** (L3): over a kind's registered graph, every two routes between the same two
 *   versions, up to a bound in length, give the same payload on the vectors.
 *
 * Payloads are compared as canonical JSON, so key order never decides a law.
 *
 * @module
 */

import * as fc from 'fast-check';

import { canonicalJson } from '../signed';
import {
  alongRoute,
  lensGraph,
  versionOf,
  type LensEdge,
  type MigrationPair,
  type Payload,
  type RouteStep,
} from '../versions';

/** The generator library the laws use, so a package's law test needs no dependency of its own. */
export { fc };

type Lens = MigrationPair | LensEdge;

const same = (a: Payload, b: Payload) => canonicalJson(a) === canonicalJson(b);

function check(holds: boolean, law: string, lens: Lens, payload: Payload): void {
  if (!holds) throw new Error(`${lens.kind} ${law} fails on ${canonicalJson(payload)}`);
}

/**
 * Both round trips of a lossless lens, on generated older and newer payloads. A lens whose `loses`
 * names data a downgrade drops is lossy and takes `assertLossy`; one whose `loses` names only
 * payloads it refuses (as `tombstone`'s names a row known by its content hash) is lossless on the
 * payloads it accepts, and the arbitraries generate only those.
 */
export function assertLossless(
  lens: Lens,
  older: fc.Arbitrary<Payload>,
  newer: fc.Arbitrary<Payload>,
  runs = 200,
): void {
  fc.assert(
    fc.property(older, (o) => {
      check(same(lens.downgrade(lens.upgrade(o)), o), 'downgrade ∘ upgrade', lens, o);
    }),
    { numRuns: runs },
  );
  fc.assert(
    fc.property(newer, (n) => {
      check(same(lens.upgrade(lens.downgrade(n)), n), 'upgrade ∘ downgrade', lens, n);
    }),
    { numRuns: runs },
  );
}

/** The laws of a lossy lens: the old round trip, and GetPut and PutGet through `restore`. */
export function assertLossy(
  lens: Lens,
  older: fc.Arbitrary<Payload>,
  newer: fc.Arbitrary<Payload>,
  runs = 200,
): void {
  const restore = lens.restore;
  if (restore === undefined) throw new Error(`${lens.kind}'s lossy lens carries no restore`);
  fc.assert(
    fc.property(older, (o) => {
      check(same(lens.downgrade(lens.upgrade(o)), o), 'downgrade ∘ upgrade', lens, o);
    }),
    { numRuns: runs },
  );
  fc.assert(
    fc.property(newer, (n) => {
      check(same(restore(lens.downgrade(n), n), n), 'GetPut', lens, n);
    }),
    { numRuns: runs },
  );
  fc.assert(
    fc.property(older, newer, (o, n) => {
      check(same(lens.downgrade(restore(o, n)), o), 'PutGet', lens, o);
    }),
    { numRuns: runs },
  );
}

/** The fields of a row a lens never touches (L4). */
export const ROW_PLACE = [
  'id',
  'kind',
  'deviceId',
  'occurredAt',
  'recordedAt',
  'supersedesId',
  'targetId',
] as const;

/** A row as it travels, with at least the fields `ROW_PLACE` names and its payload as JSON text. */
export type RowWithPayload = Readonly<Record<(typeof ROW_PLACE)[number], unknown>> & {
  readonly payload: string;
};

/**
 * That `through` (a view that brings rows to another version, such as `downgradeView`'s
 * `project`) keeps every row's place: each row it passes has the same id, kind, device, times and
 * links as the row it was given.
 */
export function assertKeepsPlace<R extends RowWithPayload>(
  through: (row: R) => R | null,
  rows: readonly R[],
): void {
  for (const row of rows) {
    const out = through(row);
    if (out === null) continue;
    for (const field of ROW_PLACE) {
      if (out[field] !== row[field]) {
        throw new Error(
          `a lens moved ${String(row.id)}'s ${field}: ${String(row[field])} became ${String(out[field])}`,
        );
      }
    }
  }
}

/** Every route from `from` to `to` in `edges` with at most `bound` steps, visiting no version twice. */
export function routesUpTo(
  edges: readonly LensEdge[],
  from: number,
  to: number,
  bound: number,
): RouteStep[][] {
  const out: RouteStep[][] = [];
  const walk = (at: number, route: RouteStep[], seen: Set<number>) => {
    if (at === to) {
      out.push(route);
      return;
    }
    if (route.length === bound) return;
    for (const edge of edges) {
      const step =
        edge.from === at
          ? { edge, forward: true }
          : edge.to === at
            ? { edge, forward: false }
            : null;
      if (step === null) continue;
      const there = step.forward ? edge.to : edge.from;
      if (seen.has(there)) continue;
      walk(there, [...route, step], new Set([...seen, there]));
    }
  };
  walk(from, [], new Set([from]));
  return out;
}

/** What a route gives a payload, or `null` when a step refuses it. */
function attempt(route: readonly RouteStep[], payload: Payload): Payload | null {
  try {
    return alongRoute(route, payload);
  } catch {
    return null;
  }
}

/**
 * L3 over the registered graph of `kind`: for each vector, every two routes from its version to
 * every other version, up to `bound` steps, give the same payload, or both refuse it. Returns the
 * number of comparisons made, so a test can say it compared something.
 */
export function assertRoutesAgree(kind: string, vectors: readonly Payload[], bound = 4): number {
  const edges = lensGraph().get(kind) ?? [];
  const versions = new Set(edges.flatMap((e) => [e.from, e.to]));
  let compared = 0;
  for (const vector of vectors) {
    const from = versionOf(vector);
    for (const to of versions) {
      if (to === from) continue;
      const results = routesUpTo(edges, from, to, bound).map((route) => attempt(route, vector));
      for (const result of results.slice(1)) {
        compared += 1;
        const first = results[0]!;
        const agree = result === null || first === null ? result === first : same(result, first);
        if (!agree) {
          throw new Error(
            `${kind}: two routes from ${from} to ${to} disagree on ${canonicalJson(vector)}`,
          );
        }
      }
    }
  }
  return compared;
}
