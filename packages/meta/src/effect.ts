/**
 * Effects are algebraic (ADR-41 §3): an operation is named with its equations. The kernel effect
 * signature holds every verb the platform supports (ADR-41 §4, call M4); a model is a handler of it.
 *
 * CALM, read as a fact about effect theories: an operation whose equations make it commutative and
 * idempotent runs on any device in any order; one that asks for an absence waits for the seal the
 * signature names.
 *
 * @module
 */

import type { Rec } from './macer';

/** The kinds of seal an operation can wait for. */
export type SealKind = 'quorum' | 'witness' | 'lease';

/** One operation of an effect signature, with the equations it claims (ADR-41 §4). */
export interface Operation {
  readonly name: string;
  /** Two uses in either order give the same view. */
  readonly commutative: boolean;
  /** A use applied twice is applied once. */
  readonly idempotent: boolean;
  /** The seal it waits for, when its meaning asks for an absence; `null` when none. */
  readonly seal: SealKind | null;
  /** Reserved: a person signs it; an agent key alone may not (ADR-36, ADR-41 §4). */
  readonly reserved: boolean;
  /** The equations in words, for readers and docs. */
  readonly equations: string;
}

const op = (
  name: string,
  commutative: boolean,
  idempotent: boolean,
  seal: SealKind | null,
  reserved: boolean,
  equations: string,
): Operation => ({ name, commutative, idempotent, seal, reserved, equations });

/** ADR-41 §4's table, in order. */
export const KERNEL: readonly Operation[] = [
  op('emit', true, true, null, false, 'idempotent; commutes'),
  op(
    'cosign',
    true,
    true,
    null,
    false,
    'idempotent per key; commutes across keys; reaching quorum is the seal',
  ),
  op('lease', false, false, 'lease', false, 'one holder per thing per interval'),
  op('check_freshness', true, true, 'witness', false, 'a read relative to a witness'),
  op('seal', true, true, 'quorum', true, 'idempotent; after it the claim is positive'),
  op('vote', true, false, 'witness', true, 'once per voter per ballot'),
  op('approve', false, true, 'quorum', true, 'idempotent; one decision per request'),
  op('pay', true, false, 'lease', true, 'once per payment id; amounts add'),
  op('consent', false, true, 'witness', true, 'grants add; a withdrawal is a later record'),
  op('prescribe', true, false, 'quorum', true, 'once per prescription id; co-signed'),
  op('register', true, true, 'quorum', false, 'adds to a roll until the roll is sealed'),
  op('book', false, false, 'lease', false, 'one holder per slot'),
  op('report', true, true, null, false, 'a view emitted as a record over sealed inputs'),
  op('let_deadline_pass', true, true, 'witness', false, 'holds once the time is witnessed'),
  op('publish', false, true, 'quorum', true, 'once per revision'),
  op('destroy', true, true, 'quorum', true, 'body-only erasure, idempotent (ADR-17 §4a)'),
  op('suspend', false, true, 'quorum', true, 'a status window; suspend and resume ordered'),
  op('infer', true, true, null, false, 'same seed and inputs give the same draft; a draft only'),
  op('answer', true, true, null, false, 'emits a draft answer'),
  op('notify', true, true, null, false, 'at least once; the receiver deduplicates by id'),
  op(
    'strike_out',
    true,
    true,
    'witness',
    false,
    'names the version it strikes; only inside its window (ADR-37 §15)',
  ),
];

/** An effect signature: a set of operations, each named once. */
export class Signature {
  private readonly byName: ReadonlyMap<string, Operation>;

  constructor(readonly operations: readonly Operation[]) {
    const m = new Map<string, Operation>();
    for (const o of operations) {
      if (m.has(o.name)) throw new Error(`operation declared twice: ${o.name}`);
      m.set(o.name, o);
    }
    this.byName = m;
  }

  /** The operation of that name, if the signature has one. */
  get(name: string): Operation | undefined {
    return this.byName.get(name);
  }

  /** A signature with more operations: a product's verb is reviewed like a new archetype (ADR-41 §4). */
  extend(more: readonly Operation[]): Signature {
    return new Signature([...this.operations, ...more]);
  }
}

/** The kernel's effect signature: every kernel verb with its equations (ADR-41 §4). */
export const kernel: Signature = new Signature(KERNEL);

/** CALM: runs on any device, in any order, with no coordination. */
export const coordinationFree = (o: Operation): boolean =>
  o.commutative && o.idempotent && o.seal === null;

/** Who signs: a person, or an agent acting under a grant. */
export type Signer =
  | { readonly kind: 'person'; readonly key: string }
  | { readonly kind: 'agent'; readonly key: string };

/** Agents draft, people sign: why this signer may not perform the operation, or `null`. */
export function signRefusal(o: Operation, signer: Signer): string | null {
  if (o.reserved && signer.kind === 'agent')
    return `${o.name} is reserved: a person signs it (ADR-36)`;
  return null;
}

/** One use of an operation: what a door hands a handler. */
export interface Call<P = unknown> {
  readonly op: string;
  readonly payload: P;
  readonly signer: Signer;
  readonly stamp: number;
}

/**
 * A handler gives operations meaning: from its state and a call, the records it emits. Its state
 * is a fold of its log (see `model.ts`), so a handler is a model.
 */
export type Handler<S, P = unknown> = (state: S, call: Call<P>) => readonly Rec[];

// The UDM step (docs/design/seven-rings.md, ring 1): every input gives a response now, an effect
// written to the record, or a deferral picked up once more has arrived, `i → r | e | d`.

/**
 * A deferral: a step that waits, naming the operation, the kind of seal it waits for and what that
 * seal is about (a record id, a rule's name, a deadline's id). A seal of that kind on that subject
 * releases it; nothing else does, so an absence never decides it.
 */
export interface Deferral {
  readonly op: string;
  readonly seal: SealKind;
  readonly awaits: string;
}

/** What one step of a during machine gives. */
export type StepOutcome<R = unknown> =
  | { readonly kind: 'response'; readonly value: R }
  | { readonly kind: 'effect'; readonly records: readonly Rec[] }
  | { readonly kind: 'deferral'; readonly deferral: Deferral };

/**
 * The outcome of a call to an operation: a deferral when the operation waits for a seal (read from
 * the signature, never from the call), otherwise the records its handler emits.
 */
export function stepOutcome(o: Operation, awaits: string, emit: () => readonly Rec[]): StepOutcome {
  if (o.seal !== null) return { kind: 'deferral', deferral: { op: o.name, seal: o.seal, awaits } };
  return { kind: 'effect', records: emit() };
}

/** A seal that has arrived: its kind and the subject it is about. */
export interface SealArrival {
  readonly seal: SealKind;
  readonly subject: string;
}

/** Whether these seals release the deferral: one of its kind, about its subject. */
export const releases = (d: Deferral, arrived: readonly SealArrival[]): boolean =>
  arrived.some((s) => s.seal === d.seal && s.subject === d.awaits);
