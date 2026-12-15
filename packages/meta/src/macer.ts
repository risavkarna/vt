/**
 * MACER's five levels as types (ADR-37 §1): Metatype, Archetype, Concept, Entity, Relation.
 *
 * A record here is the shape every other module reads: who wrote it, when (its stamp, the record
 * time of ADR-37 §14), which concept version it was written against, which entity it is about, its
 * relations, and its body. The bytes on the wire stay `@cosys/macer`'s (deterministic CBOR, ADR-37
 * §9a); this SDK works on the decoded shape and takes an id function so it never picks a hash.
 *
 * @module
 */

/** The domain a value belongs to, with that domain's invariants (ADR-37 §4, ADR-43). */
export type Metatype =
  | 'temporal'
  | 'monetary'
  | 'medical'
  | 'cadastral'
  | 'organisational'
  | 'electoral'
  | 'cryptographic';

/** The shape of a value, which fixes how it merges and when a step needs a seal (ADR-37 §3). */
export type Archetype = 'ephemeral' | 'numerical' | 'monoidal' | 'categorical' | 'algebraic';

/** The seven metatypes: ADR-37's five, in its order, then ADR-43's two. */
export const METATYPES: readonly Metatype[] = [
  'temporal',
  'monetary',
  'medical',
  'cadastral',
  'organisational',
  'electoral',
  'cryptographic',
];
/** The five archetypes, in ADR-37's order. */
export const ARCHETYPES: readonly Archetype[] = [
  'ephemeral',
  'numerical',
  'monoidal',
  'categorical',
  'algebraic',
];

/**
 * An edit window (ADR-37 §15, calls T3 and T4): strike-outs are allowed until it closes, capped by
 * time and never by count, and it closes only by a witnessed seal.
 */
export interface WindowRule {
  /** How many distinct witnesses must stamp the close (at least one). */
  readonly witnessesNeeded: number;
  /** The witnesses the concept or its frame declares, by key. */
  readonly witnesses: readonly string[];
}

/** A named, versioned record kind (ADR-37 §1, §2). */
export interface Concept {
  readonly name: string;
  readonly version: number;
  readonly metatype: Metatype;
  readonly archetype: Archetype;
  /** For an ephemeral concept: whether it is kept for audit (ADR-37 §3). Defaults to true. */
  readonly retained?: boolean;
  /** A concept whose versions may be struck out until a witnessed close (ADR-37 §15). */
  readonly window?: WindowRule;
  /** Versions stay on the author's devices; only the final version leaves (ADR-37 §15, T5). */
  readonly privateDrafts?: boolean;
  /** The relation roles a record of this concept may carry. Others are refused. */
  readonly roles?: readonly string[];
}

/** A typed link from a record to another record: a role and the target's id (ADR-37 §1). */
export interface Relation {
  readonly role: string;
  readonly target: string;
}

/** One record: an Entity's fact, written against a Concept (ADR-37 §1, §2). */
export interface Rec<B = unknown> {
  /** Content id. Two records with one id are the same record. */
  readonly id: string;
  /** `name@version` of the concept it was written against. */
  readonly concept: string;
  /** The key that signed it. */
  readonly author: string;
  /** Record time: the writer's stamp, its place on the timeline (ADR-37 §14). */
  readonly stamp: number;
  /** The entity this record is about. */
  readonly entity: string;
  readonly refs: readonly Relation[];
  readonly body: B;
}

/** `name@version`, the key a record names its concept by. */
export const conceptKey = (c: Pick<Concept, 'name' | 'version'>): string =>
  `${c.name}@${c.version}`;

/** The relation roles the kernel itself uses (ADR-37 §11, §15). */
export const KERNEL_ROLES = [
  'supersedes',
  'retracts',
  'strikes',
  'cosigns',
  'seals',
  'subject',
] as const;

/** Targets of a record's relations with the given role. */
export const targets = (r: Rec, role: string): string[] =>
  r.refs.filter((x) => x.role === role).map((x) => x.target);

/**
 * A registry of concepts: the closed world a door admits (ADR-41 §2, "every action is a record of a
 * declared concept"). A record of an undeclared concept, or with a role its concept does not list,
 * is refused with a reason.
 */
export class Registry {
  private readonly byKey: ReadonlyMap<string, Concept>;

  constructor(concepts: readonly Concept[]) {
    const m = new Map<string, Concept>();
    for (const c of concepts) {
      const k = conceptKey(c);
      if (m.has(k)) throw new Error(`concept declared twice: ${k}`);
      // As the Lean attribute does: the vocabularies are closed, and a new one needs its own ADR.
      if (!METATYPES.includes(c.metatype)) {
        throw new Error(
          `concept ${k}: metatype ${String(c.metatype)} is not one of ${METATYPES.join(', ')}`,
        );
      }
      if (!ARCHETYPES.includes(c.archetype)) {
        throw new Error(
          `concept ${k}: archetype ${String(c.archetype)} is not one of ${ARCHETYPES.join(', ')}`,
        );
      }
      m.set(k, c);
    }
    this.byKey = m;
  }

  get(key: string): Concept | undefined {
    return this.byKey.get(key);
  }

  concepts(): Concept[] {
    return [...this.byKey.values()];
  }

  /** `admits`: why a record is refused, or `null` when it is admitted. */
  refusal(r: Rec): string | null {
    const c = this.byKey.get(r.concept);
    if (!c) return `undeclared concept ${r.concept}`;
    if (c.roles) {
      const allowed = new Set<string>([...c.roles, ...KERNEL_ROLES]);
      const bad = r.refs.find((x) => !allowed.has(x.role));
      if (bad) return `role ${bad.role} not declared by ${r.concept}`;
    }
    return null;
  }

  admits(r: Rec): boolean {
    return this.refusal(r) === null;
  }
}
