/**
 * Access as relation tuples on the record hypergraph (ADR-44): Zanzibar's model, with abilities,
 * checked by a bounded walk over records the way the Horn clause `is_authorized(subject, action,
 * resource)` reads.
 *
 * - **A tuple is a record.** A `grant@1` record says `object#relation@subject`, and names the object
 *   and subject as incidences (ADR-23 §1), roles `object` and `subject`. A subject is a key
 *   (`key:K`) or a userset (`team:T#member`), so groups nest.
 * - **Rewrite rules are data.** A `Namespace` gives each relation of a type its rule: the tuples
 *   written for it (`this`), another relation of the same object (`computed`), a relation reached
 *   through a tuple (`tupleToUserset`), and unions and intersections of those. There is no
 *   exclusion: "allowed unless" reads an absence, which needs a seal (CIC Proposition 28).
 * - **Grants compose without coordination.** Every rule is monotone in the tuples, so adding grants
 *   never turns a yes into a no, on any replica, in any order.
 * - **Revocation is a positive record.** A `grant@1` record with a `retracts` ref retracts the
 *   grant it names: one concept, two kinds of record, as Care's `grant` and `revoke` are. And an `epoch@1` record for an object starts a new epoch: a grant that names an
 *   older epoch of its object stops counting, and so does one naming an epoch not yet started.
 *   vt's admin records are such epochs.
 * - **Every replica gives one verdict for one record.** `check` reads the log as of a cut (ADR-37
 *   §14), so a record is judged at its own stamp, and two replicas holding the same records agree.
 * - **The walk is bounded.** Rewrites recurse to at most `depth` steps and a cycle ends the branch.
 *
 * Thresholds ("two of three officers") are not access rules: they stay seal rules (`seal.ts`), by
 * the founder's call of 12 Dec 2026. Conditions on a grant (a period, kinds, attachments) stay in
 * the view that projects what a grant lets through, by the founder's call of the same day.
 *
 * @module
 */

import { PenLog } from './log';
import type { Rec } from './macer';

/** The concept of a relation tuple and of its retraction: one concept, two kinds of record. */
export const GRANT = 'grant@1';
export const EPOCH = 'epoch@1';

/** A subject: a key, or the set of subjects holding `relation` on `object`. */
export type Subject =
  { readonly key: string } | { readonly object: string; readonly relation: string };

/** `object#relation@subject`, a relation tuple's body. `epoch` is the epoch record it belongs to. */
export interface Tuple {
  readonly object: string;
  readonly relation: string;
  readonly subject: Subject;
  readonly epoch?: string;
}

/** An epoch of an object: from its stamp, grants naming an older epoch of the object stop counting. */
export interface Epoch {
  readonly object: string;
}

/** How a relation is computed from tuples. */
export type Rewrite =
  | { readonly this: true }
  | { readonly computed: string }
  | { readonly tupleToUserset: { readonly tupleset: string; readonly computed: string } }
  | { readonly union: readonly Rewrite[] }
  | { readonly intersection: readonly Rewrite[] };

/** An object's type is the part of its name before the colon: `authority:A` is an `authority`. */
export const typeOf = (object: string): string => object.slice(0, Math.max(0, object.indexOf(':')));

/** Each type's relations and their rules. A relation a type does not name is `{ this: true }`. */
export type Namespace = Readonly<Record<string, Readonly<Record<string, Rewrite>>>>;

const subjectName = (s: Subject): string =>
  'key' in s ? `key:${s.key}` : `${s.object}#${s.relation}`;

/** A grant record's refs: the object and the subject as incidences. */
export const grantRefs = (t: Tuple) => [
  { role: 'object', target: t.object },
  { role: 'subject', target: 'key' in t.subject ? `key:${t.subject.key}` : t.subject.object },
];

/** The tuples a log holds as of `asOf`: grants not retracted, in their object's current epoch. */
export function tuplesOf(log: PenLog<unknown>, asOf = Number.POSITIVE_INFINITY): readonly Tuple[] {
  const records = log.records().filter((r) => r.stamp <= asOf);
  const retracted = new Set<string>();
  const latestEpoch = new Map<string, Rec<unknown>>();
  for (const r of records) {
    if (r.concept === GRANT)
      for (const x of r.refs) if (x.role === 'retracts') retracted.add(x.target);
    if (r.concept === EPOCH) {
      const object = (r.body as Epoch).object;
      const held = latestEpoch.get(object);
      // Records come in (stamp, id) order, so the last seen is the latest; a tie goes to the higher id.
      if (!held || held.stamp <= r.stamp) latestEpoch.set(object, r);
    }
  }
  const out: Tuple[] = [];
  for (const r of records) {
    if (r.concept !== GRANT || retracted.has(r.id)) continue;
    if (r.refs.some((x) => x.role === 'retracts')) continue;
    const t = r.body as Tuple;
    const current = latestEpoch.get(t.object);
    // Once an object has epochs, only grants of its current one count; a grant naming an epoch
    // that has not started as of the cut does not count either.
    if (current ? t.epoch !== current.id : t.epoch !== undefined) continue;
    out.push(t);
  }
  return out;
}

export interface CheckOptions {
  /** Judge as of this record time (ADR-37 §14). Defaults to the whole log. */
  readonly asOf?: number;
  /** The most rewrite steps a walk takes. Defaults to 16. */
  readonly depth?: number;
}

/** An index of tuples by `object#relation`, built once per check. */
class Index {
  private readonly by = new Map<string, Subject[]>();
  constructor(tuples: readonly Tuple[]) {
    for (const t of tuples) {
      const k = `${t.object}#${t.relation}`;
      const list = this.by.get(k);
      if (list) list.push(t.subject);
      else this.by.set(k, [t.subject]);
    }
  }
  subjects(object: string, relation: string): readonly Subject[] {
    return this.by.get(`${object}#${relation}`) ?? [];
  }
}

/**
 * Whether `key` holds `relation` on `object`: `is_authorized(key, relation, object)`. Monotone in
 * the grants the log holds; revocation is a retracting `grant@1` or an `epoch@1` record.
 */
export function check(
  log: PenLog<unknown>,
  ns: Namespace,
  key: string,
  relation: string,
  object: string,
  options: CheckOptions = {},
): boolean {
  const index = new Index(tuplesOf(log, options.asOf));
  const depth = options.depth ?? 16;

  const holds = (obj: string, rel: string, left: number, path: ReadonlySet<string>): boolean => {
    const here = `${obj}#${rel}`;
    if (left < 0 || path.has(here)) return false;
    const next = new Set(path).add(here);
    const rule = ns[typeOf(obj)]?.[rel] ?? { this: true };
    return evalRule(rule, obj, rel, left, next);
  };

  const evalRule = (
    rule: Rewrite,
    obj: string,
    rel: string,
    left: number,
    path: ReadonlySet<string>,
  ): boolean => {
    if ('this' in rule)
      return index
        .subjects(obj, rel)
        .some((s) => ('key' in s ? s.key === key : holds(s.object, s.relation, left - 1, path)));
    if ('computed' in rule) return holds(obj, rule.computed, left - 1, path);
    if ('tupleToUserset' in rule)
      return index
        .subjects(obj, rule.tupleToUserset.tupleset)
        .some(
          (s) => !('key' in s) && holds(s.object, rule.tupleToUserset.computed, left - 1, path),
        );
    if ('union' in rule) return rule.union.some((r) => evalRule(r, obj, rel, left, path));
    return rule.intersection.every((r) => evalRule(r, obj, rel, left, path));
  };

  return holds(object, relation, depth, new Set());
}

/** A grant record, for tests and for apps writing tuples. The id function is the caller's. */
export function grantRecord(
  t: Tuple,
  author: string,
  stamp: number,
  idOf: (content: Omit<Rec<Tuple>, 'id'>) => string,
): Rec<Tuple> {
  const content = { concept: GRANT, author, stamp, entity: t.object, refs: grantRefs(t), body: t };
  return { id: idOf(content), ...content };
}

/** The subject a tuple names, as text: `key:K` or `object#relation`. */
export { subjectName };
