/**
 * The registration ceremony's records (track 3, upstream's `runRegistrationCeremony`, read at
 * a8b3835): a voter's sealed registration request and its device's association request, as the
 * voter's peer writes them and the officer's peer takes them in.
 *
 * A request names its election's proposal (`of`) and carries the voter's signing key, so an
 * officer who has never seen the voter can check its signature: the author is the user id of that
 * key, as every user's is (`userIdOf`). The registrant's answers travel sealed to one officer's
 * intake key (`USER_ENCRYPTION_KEY`, from `enable-intake`), an X25519 box under HKDF-SHA-256 and
 * XChaCha20-Poly1305, so the shared store holds only the envelope. Upstream seals the same three
 * tiers (public, private, selective) to the same key.
 *
 * The core's older request shape, `{election}` against an `ELECTION` record, stays for the
 * in-process election (`registration.ts`); the validator tells them apart by their fields.
 *
 * @module
 */

import {
  bytesToHex,
  hexToBytes,
  hkdfSha256,
  randomBytes,
  sha256Hex,
  tryOpen,
  seal,
  x25519KeyPair,
  x25519SharedSecret,
} from '@cosys/crypto';
import type { Rec } from '@cosys/meta';

import { ASSOCIATION_REQUEST, REGISTRATION_REQUEST, key } from '../concepts';
import { record } from '../records';
import type { ElectionProposalBody } from './setup';

/** A random (version 4) UUID, as upstream names registrants and association requests. */
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
/** The domain tag every registration envelope is sealed under. */
export const ENVELOPE_INFO = 'vt/registration-envelope/1';

export interface Envelope {
  /** The sender's one-time X25519 public key, hex. */
  readonly epk: string;
  /** 24 bytes, hex. */
  readonly nonce: string;
  readonly ct: string;
}

/** A voter's request to be on an election's roll, its answers sealed. */
export interface CeremonyRequestBody {
  readonly election: string;
  readonly registrant: string;
  /** The voter's signing key: its author is this key's user id. */
  readonly key: string;
  /** The officer's intake key the envelope is sealed to. */
  readonly sealedTo: string;
  readonly envelope: Envelope;
}

/** A device asks to be associated with the registrant its voter's request names. */
export interface AssociationRequestBody {
  readonly election: string;
  readonly registrant: string;
  readonly request: string;
  readonly deviceKey: string;
}

/** What the envelope holds: upstream's `RegistrationTiers`. */
export interface Tiers {
  readonly public: Readonly<Record<string, unknown>>;
  readonly privateDetails: readonly { readonly name: string; readonly value: string }[];
  readonly selectiveDetails: readonly { readonly name: string; readonly value: string }[];
}

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

function boxKey(shared: Uint8Array, epk: Uint8Array): Uint8Array {
  return hkdfSha256(shared, epk, enc(ENVELOPE_INFO), 32);
}

/** Seals `plaintext` to an X25519 public key (hex). */
export function sealEnvelope(publicKey: string, plaintext: Uint8Array): Envelope {
  const seed = randomBytes(32);
  const e = x25519KeyPair(seed);
  try {
    const k = boxKey(x25519SharedSecret(e.secretKey, hexToBytes(publicKey)), e.publicKey);
    const nonce = randomBytes(24);
    const ct = seal(k, nonce, plaintext, enc(ENVELOPE_INFO));
    k.fill(0);
    return { epk: bytesToHex(e.publicKey), nonce: bytesToHex(nonce), ct: bytesToHex(ct) };
  } finally {
    seed.fill(0);
    e.secretKey.fill(0);
  }
}

/** Opens an envelope with the X25519 secret it was sealed to, or `null` if it does not open. */
export function openEnvelope(secret: Uint8Array, box: Envelope): Uint8Array | null {
  try {
    const epk = hexToBytes(box.epk);
    const k = boxKey(x25519SharedSecret(secret, epk), epk);
    const out = tryOpen(k, hexToBytes(box.nonce), hexToBytes(box.ct), enc(ENVELOPE_INFO));
    k.fill(0);
    return out;
  } catch {
    return null;
  }
}

/** Upstream's `deviceKeyTag`: the first 16 hex of the SHA-256 of the key's hex text. */
export const deviceKeyTag = (publicKey: string): string => sha256Hex(enc(publicKey)).slice(0, 16);

export const requestEntity = (proposalEntity: string, registrant: string): string =>
  `${proposalEntity}/registrant/${registrant}`;
export const associationEntity = (requestEntity: string, request: string): string =>
  `${requestEntity}/association/${request}`;

/** A voter's sealed registration request. */
export const registrationRequest = (
  voter: string,
  proposal: Rec<ElectionProposalBody>,
  body: Omit<CeremonyRequestBody, 'election'>,
  at: number,
): Rec<CeremonyRequestBody> =>
  record({
    concept: key(REGISTRATION_REQUEST),
    author: voter,
    stamp: at,
    entity: requestEntity(proposal.entity, body.registrant),
    refs: [{ role: 'of', target: proposal.id }],
    body: { election: proposal.body.election, ...body },
  });

/** The voter's device asks to be associated with the registrant of its request. */
export const associationRequest = (
  request: Rec<CeremonyRequestBody>,
  association: string,
  deviceKey: string,
  at: number,
): Rec<AssociationRequestBody> =>
  record({
    concept: key(ASSOCIATION_REQUEST),
    author: request.author,
    stamp: at,
    entity: associationEntity(request.entity, association),
    refs: [{ role: 'of', target: request.id }],
    body: {
      election: request.body.election,
      registrant: request.body.registrant,
      request: association,
      deviceKey,
    },
  });

/** Whether a registration request is the ceremony's, not the in-process core's `{election}`. */
export const isCeremonyRequest = (r: Rec): r is Rec<CeremonyRequestBody> =>
  r.concept === key(REGISTRATION_REQUEST) &&
  typeof (r.body as { registrant?: unknown } | null)?.registrant === 'string';
