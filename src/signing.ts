/**
 * Signing (plan task 1.5, ADR-0006, ADR-0007): every shared record is signed by its author's key,
 * over deterministic CBOR, with a domain tag, and checked on arrival at every party.
 *
 * - **What is signed.** `DOMAIN`, a zero byte, then the record (id, concept, author, stamp, entity,
 *   refs, body) as RFC 8949 §4.2.1 deterministic CBOR from `@cosys/cbor`. A float or a `null`
 *   anywhere is refused before signing (the ADR-37 §9a profile), so two parties never disagree on
 *   the bytes of one record. The domain tag means a record signature never verifies as anything
 *   else, such as a TSA stamp (`src/time/tsa.ts` signs `vt/tsa-stamp/1`).
 * - **The signature rides beside the content.** `sig` is not part of the id: the id names the
 *   content, and Ed25519 is deterministic, so one author and one content give one signature.
 * - **Who holds which key.** A `Directory` maps a party's name to its public key and its kind,
 *   `person` or `agent`. A record whose author is not in it, whose id is not its content's hash, or
 *   whose signature does not verify is refused (laws C5, H4).
 * - **Agents draft, people sign** (AGENTS.md rule 5, law A3). A reserved concept (the election, a
 *   registration decision, the roll seal, a final vote, the result seal, a key release) signed by an agent key is
 *   refused, whatever else it carries.
 *
 * Keys live in memory here; where a person's key is kept on a device is the daemon's decision.
 *
 * @module
 */

import { CBOR, type CborObject } from '@cosys/cbor';
import { bytesToHex, generateSigningKey, hexToBytes, sign, signingPublicKey } from '@cosys/crypto';
import type { Rec } from '@cosys/meta';

import {
  ADMIN_CANCELLATION,
  CERTIFICATION,
  CERTIFICATION_PROPOSAL,
  COSIGN,
  ELECTION,
  KEY_RELEASE,
  FINAL_VOTE,
  INVITATION,
  INVITATION_CANCELLATION,
  REGISTRATION_DECISION,
  RESULT_SEAL,
  ROLL_FINAL,
  SIGNING_SESSION,
  key,
} from './concepts';
import { verifyEd25519 } from './ed25519';
import { idOf } from './records';

export const DOMAIN = 'cosys-vt/record/1';

/** A record with its author's signature: hex Ed25519 over `signedBytes`. */
export type Signed<B = unknown> = Rec<B> & { readonly sig: string };

export type KeyKind = 'person' | 'agent';

/**
 * The concepts only a person's key may sign (AGENTS.md rule 5): votes, seals, certifications and
 * officer signatures, which an officer gives by opening a signing session, cosigning one,
 * cancelling an administration change, or sending or withdrawing an invitation.
 */
export const RESERVED: ReadonlySet<string> = new Set(
  [
    ELECTION,
    REGISTRATION_DECISION,
    ROLL_FINAL,
    FINAL_VOTE,
    RESULT_SEAL,
    KEY_RELEASE,
    CERTIFICATION_PROPOSAL,
    CERTIFICATION,
    SIGNING_SESSION,
    COSIGN,
    ADMIN_CANCELLATION,
    INVITATION,
    INVITATION_CANCELLATION,
  ].map(key),
);

/** A JSON value as deterministic CBOR. Refuses floats, `null` and anything that is not JSON. */
export function cborOf(x: unknown, at = '$'): CborObject {
  if (typeof x === 'string') return CBOR.String(x);
  if (typeof x === 'boolean') return CBOR.Boolean(x);
  if (typeof x === 'number') {
    if (!Number.isSafeInteger(x))
      throw new Error(`${at}: ${x} is not a safe integer; floats are never signed`);
    return CBOR.Int(x);
  }
  if (Array.isArray(x)) {
    const a = CBOR.Array();
    x.forEach((y, i) => a.add(cborOf(y, `${at}[${i}]`)));
    return a;
  }
  if (x !== null && typeof x === 'object') {
    const m = CBOR.Map();
    for (const [k, v] of Object.entries(x as Record<string, unknown>)) {
      if (v !== undefined) m.set(CBOR.String(k), cborOf(v, `${at}.${k}`));
    }
    return m;
  }
  throw new Error(`${at}: ${x === null ? 'null' : typeof x} is never signed`);
}

/** The bytes a record's signature covers. */
export function signedBytes(r: Rec): Uint8Array {
  const content = cborOf({
    id: r.id,
    concept: r.concept,
    author: r.author,
    stamp: r.stamp,
    entity: r.entity,
    refs: r.refs,
    body: r.body,
  }).encode();
  const tag = new TextEncoder().encode(DOMAIN);
  const out = new Uint8Array(tag.length + 1 + content.length);
  out.set(tag, 0);
  out.set(content, tag.length + 1);
  return out;
}

export interface Holder {
  readonly key: string;
  readonly kind: KeyKind;
}

/** Who holds which public key: the parties of a network, as its founding and joins declare them. */
export class Directory {
  private readonly byName = new Map<string, Holder>();

  constructor(private readonly parent: Directory | null = null) {}

  /** A directory that reads this one and adds keys of its own, without copying the map. */
  child(): Directory {
    return new Directory(this);
  }

  add(name: string, key: string, kind: KeyKind): void {
    const had = this.get(name);
    if (had && (had.key !== key || had.kind !== kind))
      throw new Error(`${name} already holds another key`);
    this.byName.set(name, { key, kind });
  }

  get(name: string): Holder | undefined {
    return this.byName.get(name) ?? this.parent?.get(name);
  }

  /** Whether this directory itself holds `name`, not only an overlay it is built on. */
  hasOwn(name: string): boolean {
    return this.byName.has(name);
  }
}

/** A party's secret key, held by the party alone. It offers `sign` and nothing that reads the key (law H7). */
export class Signer {
  readonly #secret: Uint8Array;
  readonly key: string;

  constructor(
    readonly name: string,
    readonly kind: KeyKind,
    secret: Uint8Array = generateSigningKey(),
  ) {
    this.#secret = secret;
    this.key = bytesToHex(signingPublicKey(secret));
  }

  /** Signs a record this party wrote. Refuses another author's record and, for an agent, a reserved one. */
  sign<B>(r: Rec<B>): Signed<B> {
    if (r.author !== this.name) throw new Error(`${this.name} cannot sign ${r.author}'s record`);
    if (this.kind === 'agent' && RESERVED.has(r.concept))
      throw new Error(`an agent key never signs ${r.concept}`);
    const { id, concept, author, stamp, entity, refs, body } = r;
    const plain = { id, concept, author, stamp, entity, refs, body };
    return { ...plain, sig: bytesToHex(sign(signedBytes(plain), this.#secret)) };
  }
}

/**
 * Signature answers already computed in this process, by holder key, signature and content id. A
 * verification depends only on those three, so a record every party checks costs one curve check
 * here and not one per party (in-process worlds and tests hold many parties in one process). The
 * map is cleared when it fills, so a long-lived daemon keeps a bounded cache.
 */
const verified = new Map<string, boolean>();
const VERIFY_CACHE_MAX = 100_000;

/** Why a record is refused on arrival, or `null` if its signature holds. */
export function signatureRefusal(
  dir: Directory,
  r: Rec & { readonly sig?: unknown },
): string | null {
  const { sig } = r;
  if (typeof sig !== 'string') return 'unsigned';
  const holder = dir.get(r.author);
  if (!holder) return `unknown author ${r.author}`;
  const { concept, author, stamp, entity, refs, body } = r;
  if (idOf({ concept, author, stamp, entity, refs, body }) !== r.id)
    return 'id is not the hash of its content';
  const key = `${holder.key}\u0000${sig}\u0000${r.id}`;
  let ok = verified.get(key);
  if (ok === undefined) {
    try {
      ok = verifyEd25519(hexToBytes(sig), signedBytes(r), hexToBytes(holder.key));
    } catch (err) {
      return `not signable: ${err instanceof Error ? err.message : String(err)}`;
    }
    if (verified.size >= VERIFY_CACHE_MAX) verified.clear();
    verified.set(key, ok);
  }
  if (!ok) return 'bad signature';
  if (holder.kind === 'agent' && RESERVED.has(r.concept)) return `an agent key signed ${r.concept}`;
  return null;
}
