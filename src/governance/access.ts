/**
 * vt's officers as relation tuples (ADR-44, vt first): an authority's administrations are epochs,
 * and each officer's scopes are tuples `authority:A#<scope>@key:<user>` in the epoch of the
 * administration that named them. `check` over these tuples answers who holds a scope at a time,
 * which `managersOf` answers today from the records directly; `test/governance/access.test.ts`
 * holds the two to the same answers.
 *
 * Thresholds stay seal rules (founder, 12 Dec 2026): the tuples say who may act, and `managersOf`'s
 * threshold says how many must co-sign.
 *
 * Derived and droppable, like `entry_refs` (ADR-23 §3): nothing here is signed or sent.
 *
 * @module
 */

import { EPOCH, GRANT, PenLog, check, grantRefs, type Rec, type Tuple } from '@cosys/meta';

import { ADMIN, OFFICER, key } from '../concepts';

type Body = Readonly<Record<string, unknown>>;

/** The epoch id of an authority's administration effective from `effectiveAt`. */
export const epochId = (authority: string, effectiveAt: number): string =>
  `admin/${authority}/${effectiveAt}`;

/**
 * The tuple log of a vt log. An administration becomes an epoch of `authority:A` stamped at its
 * `effectiveAt`, so a check as of `at` reads the administration in effect then. An officer becomes
 * one grant per scope, stamped at the start of time: it counts whenever its administration does.
 */
export function officerTuples(log: PenLog): PenLog<unknown> {
  const out: Rec<unknown>[] = [];
  for (const r of log.records()) {
    const b = r.body as Body;
    if (r.concept === key(ADMIN)) {
      const at = Number(b.effectiveAt);
      const object = `authority:${String(b.authority)}`;
      out.push({
        id: epochId(String(b.authority), at),
        concept: EPOCH,
        author: r.author,
        stamp: at,
        entity: object,
        refs: [{ role: 'enacts', target: r.id }],
        body: { object },
      });
    }
    if (r.concept === key(OFFICER) && Array.isArray(b.scopes)) {
      for (const scope of b.scopes as unknown[]) {
        const t: Tuple = {
          object: `authority:${String(b.authority)}`,
          relation: String(scope),
          subject: { key: String(b.user) },
          epoch: epochId(String(b.authority), Number(b.admin)),
        };
        out.push({
          id: `${r.id}/${String(scope)}`,
          concept: GRANT,
          author: r.author,
          stamp: Number.NEGATIVE_INFINITY,
          entity: t.object,
          refs: [...grantRefs(t), { role: 'of', target: r.id }],
          body: t,
        });
      }
    }
  }
  return PenLog.of(out);
}

/** Whether `user` holds `scope` on `authority` at `at`: the tuple check. */
export const holdsScope = (
  tuples: PenLog<unknown>,
  user: string,
  authority: string,
  scope: string,
  at: number,
): boolean => check(tuples, {}, user, scope, `authority:${authority}`, { asOf: at });
