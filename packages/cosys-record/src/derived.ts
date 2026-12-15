/**
 * **The `derived:` class** (ADR-27 §3, founder call 2: four kinds, because their routes differ;
 * PLAN M28-1). Anything computed from rows is a derived artifact: never the source, it names its
 * inputs, and it runs where the keys are. One that leaves the unit that computed it, or must be
 * traceable for an erasure, is a row of one of these kinds in that unit's log. None travels under
 * an ordinary grant; each has its own route, and each writes its `refs` (ADR-23 §2): a small
 * artifact names its inputs with `reads`, a large one carries an input manifest (§3, rule 2).
 *
 * **No number about a person** (ADR-23 §5 as amended, rule 4; `registerKinds` refuses a scoring
 * field). An aggregate's counts are shown only from `MIN_COUNT` up: a smaller cell is `null`, as
 * founder call 4 set it (a count of 10, until counsel says otherwise).
 *
 * Reading the shapes registers nothing; `derived-kinds.ts` does.
 *
 * @module
 */
import * as z from 'zod';

import type { KindSpec } from './kinds';
import { incidenceSchema, type RefKind } from './refs';

export const DERIVED_MODALITY = 'derived';

export const DERIVED_KINDS = [
  'derived:aggregate',
  'derived:model',
  'derived:finding',
  'derived:simulation',
] as const;

export type DerivedKind = (typeof DERIVED_KINDS)[number];

/** The closed list of a segment sink's purposes (ADR-27 §4, rule 1; founder call 3). */
export const SINK_PURPOSES = ['security', 'analytics', 'audits'] as const;
export type SinkPurpose = (typeof SINK_PURPOSES)[number];

/** Below this, a count about people is not shown (founder call 4, until counsel says otherwise). */
export const MIN_COUNT = 10;

/** How long a segment sink keeps what it computed, in days (founder call 4). */
export const SINK_RETENTION_DAYS = 90;

/**
 * The routes (ADR-27 §3's table). `travels` is `false` for all four, so no grant, view or
 * retraction carries one; the route beside it is the registry's third answer, as for `pay:`.
 * A trained model's manifest goes nowhere: the weights stay outside the record (ADR-05 §R5).
 */
export const DERIVED_KIND_SPECS: { readonly [K in DerivedKind]: KindSpec } = {
  'derived:aggregate': { travels: false, relay: 'scope_parties' },
  'derived:model': { travels: false },
  'derived:finding': { travels: false, relay: 'concerned_units' },
  'derived:simulation': { travels: false, relay: 'run_parties' },
};

const refs = z.array(incidenceSchema).max(64);
const text = z.string().trim().min(1).max(500);

/**
 * An input manifest (ADR-27 §3, rule 2), for an artifact too large to name each input: the
 * selection, its window, the consent class of its inputs, and the Merkle root over the input ids,
 * whose list the holding unit keeps beside the artifact (`manifest.ts`).
 */
/**
 * **Which algebra an aggregate is** (ADR-27 §10.1; PLAN M28-7), declared in its manifest before it is
 * built, because the algebra decides how it answers an erasure, whether parts from two segments
 * combine, and whether a duplicate delivery is safe. `ALGEBRA_RULES` is §10.1's table.
 */
export const ALGEBRAS = ['group', 'semilattice', 'monoid', 'none'] as const;
export type Algebra = (typeof ALGEBRAS)[number];

export const ALGEBRA_RULES: {
  readonly [A in Algebra]: {
    /** What an erasure of one person does to it. */
    readonly erasure: 'subtract' | 'recompute';
    /** How parts from two segments become one (ADR-27 §4, rule 4), or never. */
    readonly acrossSegments: 'add' | 'join' | 'combine' | 'never';
    /** Whether a duplicate delivery is safe, needs dedup by id first, or forces a recompute. */
    readonly duplicates: 'safe' | 'dedup' | 'recompute';
  };
} = {
  group: { erasure: 'subtract', acrossSegments: 'add', duplicates: 'dedup' },
  semilattice: { erasure: 'recompute', acrossSegments: 'join', duplicates: 'safe' },
  monoid: { erasure: 'recompute', acrossSegments: 'combine', duplicates: 'dedup' },
  none: { erasure: 'recompute', acrossSegments: 'never', duplicates: 'recompute' },
};

/**
 * Whether a count read from a sketch may be shown (ADR-27 §10.1, added 2026-11-04): only when the
 * lower end of its error bound clears `MIN_COUNT`, so an estimate never shows a group smaller than
 * the minimum.
 */
export function sketchShows(lowerBound: number): boolean {
  return lowerBound >= MIN_COUNT;
}

export const inputManifestSchema: z.ZodObject<
  {
    selection: z.ZodString;
    from: z.ZodISODateTime;
    until: z.ZodISODateTime;
    consent: z.ZodString;
    inputs: z.ZodInt;
    root: z.ZodString;
    algebra: z.ZodOptional<
      z.ZodEnum<{
        group: 'group';
        semilattice: 'semilattice';
        monoid: 'monoid';
        none: 'none';
      }>
    >;
  },
  z.core.$strict
> = z.strictObject({
  selection: text,
  from: z.iso.datetime({ offset: true }),
  until: z.iso.datetime({ offset: true }),
  consent: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
  inputs: z.int().min(0),
  root: z.string().regex(/^[0-9a-f]{64}$/),
  /** Which algebra the artifact is (§10.1): required of an aggregate, optional elsewhere. */
  algebra: z.enum(ALGEBRAS).optional(),
});
export type InputManifest = z.infer<typeof inputManifestSchema>;

/** A count about people, shown only from `MIN_COUNT` up; a smaller one is withheld as `null`. */
const count = z
  .int()
  .min(0)
  .nullable()
  .refine((n) => n === null || n === 0 || n >= MIN_COUNT, {
    message: `a count about people below ${MIN_COUNT} is withheld`,
  });

export const DERIVED_PAYLOAD_SCHEMAS: {
  readonly 'derived:aggregate': z.ZodObject<
    {
      refs: z.ZodArray<
        z.ZodObject<
          {
            role: z.ZodString;
            to: z.ZodString;
            kind: z.ZodDefault<z.ZodEnum<z.core.util.ToEnum<RefKind>>>;
            at: z.ZodOptional<z.ZodISODateTime>;
          },
          z.core.$strict
        >
      >;
      manifest: z.ZodObject<
        {
          selection: z.ZodString;
          from: z.ZodISODateTime;
          until: z.ZodISODateTime;
          consent: z.ZodString;
          inputs: z.ZodInt;
          root: z.ZodString;
          algebra: z.ZodNonOptional<
            z.ZodOptional<
              z.ZodEnum<{
                group: 'group';
                semilattice: 'semilattice';
                monoid: 'monoid';
                none: 'none';
              }>
            >
          >;
        },
        z.core.$strict
      >;
      purpose: z.ZodEnum<{
        security: 'security';
        analytics: 'analytics';
        audits: 'audits';
      }>;
      counts: z.ZodRecord<z.ZodString, z.ZodNullable<z.ZodInt>>;
    },
    z.core.$strict
  >;
  readonly 'derived:model': z.ZodObject<
    {
      refs: z.ZodArray<
        z.ZodObject<
          {
            role: z.ZodString;
            to: z.ZodString;
            kind: z.ZodDefault<z.ZodEnum<z.core.util.ToEnum<RefKind>>>;
            at: z.ZodOptional<z.ZodISODateTime>;
          },
          z.core.$strict
        >
      >;
      manifest: z.ZodObject<
        {
          selection: z.ZodString;
          from: z.ZodISODateTime;
          until: z.ZodISODateTime;
          consent: z.ZodString;
          inputs: z.ZodInt;
          root: z.ZodString;
          algebra: z.ZodOptional<
            z.ZodEnum<{
              group: 'group';
              semilattice: 'semilattice';
              monoid: 'monoid';
              none: 'none';
            }>
          >;
        },
        z.core.$strict
      >;
      name: z.ZodString;
      weights: z.ZodString;
    },
    z.core.$strict
  >;
  readonly 'derived:finding': z.ZodObject<
    {
      refs: z.ZodArray<
        z.ZodObject<
          {
            role: z.ZodString;
            to: z.ZodString;
            kind: z.ZodDefault<z.ZodEnum<z.core.util.ToEnum<RefKind>>>;
            at: z.ZodOptional<z.ZodISODateTime>;
          },
          z.core.$strict
        >
      >;
      purpose: z.ZodEnum<{
        security: 'security';
        analytics: 'analytics';
        audits: 'audits';
      }>;
      found: z.ZodString;
    },
    z.core.$strict
  >;
  readonly 'derived:simulation': z.ZodObject<
    {
      refs: z.ZodArray<
        z.ZodObject<
          {
            role: z.ZodString;
            to: z.ZodString;
            kind: z.ZodDefault<z.ZodEnum<z.core.util.ToEnum<RefKind>>>;
            at: z.ZodOptional<z.ZodISODateTime>;
          },
          z.core.$strict
        >
      >;
      commit: z.ZodString;
      scenario: z.ZodString;
      profile: z.ZodString;
      seed: z.ZodInt;
      result: z.ZodRecord<
        z.ZodString,
        z.ZodUnion<readonly [z.ZodNumber, z.ZodString, z.ZodBoolean]>
      >;
    },
    z.core.$strict
  >;
} = {
  'derived:aggregate': z.strictObject({
    refs,
    /** An aggregate says which algebra it is, before it is built (ADR-27 §10.1). */
    manifest: inputManifestSchema.required({ algebra: true }),
    purpose: z.enum(SINK_PURPOSES),
    counts: z.record(z.string().regex(/^[a-z][a-z0-9_.-]{0,59}$/), count),
  }),
  'derived:model': z.strictObject({
    refs,
    manifest: inputManifestSchema,
    name: text,
    /** SHA-256 of the weights, which stay outside the record. */
    weights: z.string().regex(/^[0-9a-f]{64}$/),
  }),
  'derived:finding': z.strictObject({
    refs,
    purpose: z.enum(SINK_PURPOSES),
    /** What was found, in words; a finding about a key goes to that key's operator, never wider. */
    found: text,
  }),
  'derived:simulation': z.strictObject({
    refs,
    /** The four things that make a run again (ADR-27 §7). */
    commit: z.string().regex(/^[0-9a-f]{7,40}$/),
    scenario: text,
    profile: text,
    seed: z.int(),
    /** What the run said, as its harness reports it. */
    result: z.record(z.string().max(60), z.union([z.number(), z.string().max(200), z.boolean()])),
  }),
} as const satisfies { readonly [K in DerivedKind]: z.ZodType };

export type DerivedPayload<K extends DerivedKind> = z.infer<(typeof DERIVED_PAYLOAD_SCHEMAS)[K]>;
