/**
 * The shared glossary: socioware's ubiquitous language as MACER concepts (rings 3 and 4 in
 * `docs/design/seven-rings.md`). Each app's vocabulary is its own olog; a term here is in the
 * ontolog, used the same way by people, records and code across apps.
 *
 * A term names one concept and the record kinds that are records of it, per family. A concept may
 * have one or more kinds (founder, 12 Dec 2026): Care's `grant` and `revoke` are both records of the
 * `grant` concept, one adding a tuple and one retracting it. Families are `record` (the ADR-02 kinds
 * of `@cosys/record`'s registry) and `vt` (vt's MACER concepts); a test in each checks the names.
 *
 * Two words collide across apps, and the founder chose which side is qualified (12 Dec 2026):
 * "role" keeps its everyday sense (a party's job) and ADR-23's incidence role is a "ref role" in
 * prose; "share" keeps Care's sense (a grant) and vt's DKG share is a "key share".
 *
 * The Nepali labels are first candidates for a Nepali reader's review (`neReviewed: false`), except
 * where Care already shows the word.
 *
 * @module
 */

import { conceptKey, Registry, type Concept } from './macer';

/** Where a kind's name is registered. */
export type KindFamily = 'record' | 'vt';

export interface Term {
  /** The word in code and in English prose. */
  readonly term: string;
  readonly en: string;
  readonly ne: string;
  /** Whether a Nepali reader has checked `ne` (Care's own strings count as checked). */
  readonly neReviewed: boolean;
  /** One sentence: what the word means across apps. */
  readonly means: string;
  readonly concept: Concept;
  /** The record kinds that are records of this concept, per family. One concept, one or more kinds. */
  readonly kinds: Readonly<Partial<Record<KindFamily, readonly string[]>>>;
}

const org = (name: string, archetype: Concept['archetype'], roles: readonly string[]): Concept => ({
  name,
  version: 1,
  metatype: 'organisational',
  archetype,
  roles,
});

/** The first six shared terms, in the order the research note gives them. */
export const GLOSSARY: readonly Term[] = [
  {
    term: 'team',
    en: 'team',
    ne: 'टोली',
    neReviewed: false,
    means:
      'people who act together under one policy: an authority’s officers, a clinic’s staff, a family',
    concept: org('team', 'categorical', ['member', 'policy']),
    kinds: { vt: ['admin@1'] },
  },
  {
    term: 'role',
    en: 'role',
    ne: 'भूमिका',
    neReviewed: false,
    means:
      'a party’s job in a team, as the set of abilities it holds (vt’s officer scopes, a clinic’s front desk or clinician)',
    concept: org('role', 'algebraic', ['team', 'holder']),
    kinds: { vt: ['officer@1'] },
  },
  {
    term: 'policy',
    en: 'policy',
    ne: 'नीति',
    neReviewed: false,
    means:
      'the rules a team acts under, versioned by epoch: who may sign what, and how many must co-sign',
    concept: org('policy', 'categorical', ['of', 'supersedes']),
    kinds: { vt: ['intake_policy@1'] },
  },
  {
    term: 'circle',
    en: 'circle',
    ne: 'घेरा',
    neReviewed: true,
    means:
      'who is inside, for trust: a patient’s family circle, a trust circle of ADR-39 and ADR-40; leaving is a new epoch',
    concept: org('circle', 'algebraic', ['member']),
    kinds: {},
  },
  {
    term: 'seal',
    en: 'seal',
    ne: 'छाप',
    neReviewed: false,
    means:
      'a positive record that closes a question an absence would leave open: a quorum’s co-signatures, a witness, a lease (ADR-37)',
    concept: org('seal', 'algebraic', ['seals', 'cosigns']),
    kinds: { record: ['clinic:seal'], vt: ['result_seal@1'] },
  },
  {
    term: 'grant',
    en: 'share',
    ne: 'सेयर',
    neReviewed: true,
    means:
      'a relation tuple: this key may do this to that (ADR-44); people say “share”, and a revoke retracts one',
    concept: org('grant', 'algebraic', ['object', 'subject', 'retracts']),
    kinds: { record: ['grant', 'revoke'], vt: [] },
  },
];

/** Words that mean two things across apps, and what each sense is called (founder, 12 Dec 2026). */
export const COLLISIONS: readonly {
  readonly word: string;
  readonly keeps: string;
  readonly qualified: string;
  readonly as: string;
}[] = [
  {
    word: 'role',
    keeps: 'a party’s job in a team (the glossary’s `role`)',
    qualified: 'an incidence role of ADR-23 (`refs[].role`)',
    as: 'ref role',
  },
  {
    word: 'share',
    keeps: 'Care’s share of a record (the glossary’s `grant`)',
    qualified: 'a keyholder’s DKG share in vt',
    as: 'key share',
  },
];

/** The glossary's concepts as a registry, so a record of a shared term is admitted like any other. */
export const glossaryRegistry = (): Registry => new Registry(GLOSSARY.map((t) => t.concept));

/** The term a record kind belongs to, or `undefined`: many kinds may name one term. */
export function termOfKind(family: KindFamily, kind: string): Term | undefined {
  return GLOSSARY.find((t) => t.kinds[family]?.includes(kind));
}

/** The concept key a kind lifts to through the glossary, as `name@version`. */
export const conceptOfKind = (family: KindFamily, kind: string): string | undefined => {
  const t = termOfKind(family, kind);
  return t === undefined ? undefined : conceptKey(t.concept);
};
