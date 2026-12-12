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

import {
  ASSOCIATION_DECISION,
  ASSOCIATION_REQUEST,
  ATTESTATION_ANSWER,
  ATTESTATION_CHALLENGE,
  REGISTRATION_DECISION,
  REGISTRATION_REQUEST,
  key,
} from '../concepts';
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
  /** The voter's registration code and its signature binding it to the registrant id. */
  readonly registrationCode?: string;
  readonly codeBinding?: string;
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

/** The checklist items an officer confirms, in upstream's canonical order (D-07). */
export const CHECKLIST_ITEMS = ['id', 'roll', 'eligibility', 'none'] as const;
export type ChecklistItem = (typeof CHECKLIST_ITEMS)[number];

/** Upstream's `isChecklistGateMet`: something checked, and not `none` beside a real check. */
export const checklistGateMet = (items: readonly ChecklistItem[]): boolean =>
  items.length > 0 && !(items.includes('none') && items.some((i) => i !== 'none'));

/** An officer's decision on a ceremony request: the checklist it confirmed, and a refusal's reason
 * by its digest only (the reason may name the person; it stays with the officer). */
export interface CeremonyDecisionBody {
  readonly outcome: 'a' | 'r';
  readonly checklist: readonly ChecklistItem[];
  /** Empty for an approval: a signed body holds no null. */
  readonly reasonDigest: string;
}

/** An officer's step on an association request: challenge it, or decide it, with why if refused. */
export interface AssociationDecisionBody {
  readonly status: 'c' | 'a' | 'r';
  /** Empty unless refused. */
  readonly refusal: string;
}

/** The one-time value a device's attestation must sign. */
export interface ChallengeBody {
  readonly nonce: string;
}

/** A device's answer: the attestation kind, and the challenge's nonce it signs. */
export interface AnswerBody {
  readonly kind: 'token';
  readonly nonce: string;
}

export const decisionEntity = (requestEntity: string): string => `${requestEntity}/decision`;
export const challengeEntity = (associationEntity: string): string =>
  `${associationEntity}/challenge`;
export const answerEntity = (challengeEntity: string): string => `${challengeEntity}/answer`;

/** An officer decides a voter's registration request. */
export const decideRequest = (
  officer: string,
  request: Rec<CeremonyRequestBody>,
  body: CeremonyDecisionBody,
  at: number,
): Rec<CeremonyDecisionBody> =>
  record({
    concept: key(REGISTRATION_DECISION),
    author: officer,
    stamp: at,
    entity: decisionEntity(request.entity),
    refs: [{ role: 'decides', target: request.id }],
    body,
  });

/** An officer's step on a device's association request. */
export const decideAssociation = (
  officer: string,
  association: Rec<AssociationRequestBody>,
  body: AssociationDecisionBody,
  at: number,
): Rec<AssociationDecisionBody> =>
  record({
    concept: key(ASSOCIATION_DECISION),
    author: officer,
    stamp: at,
    entity: decisionEntity(association.entity),
    refs: [{ role: 'decides', target: association.id }],
    body,
  });

/** The challenge that goes with a `c` step. */
export const challenge = (
  officer: string,
  step: Rec<AssociationDecisionBody>,
  nonce: string,
  at: number,
): Rec<ChallengeBody> =>
  record({
    concept: key(ATTESTATION_CHALLENGE),
    author: officer,
    stamp: at,
    entity: challengeEntity(step.entity),
    refs: [{ role: 'of', target: step.id }],
    body: { nonce },
  });

/** The device's answer to a challenge, signed by the voter's key. */
export const answer = (voter: string, c: Rec<ChallengeBody>, at: number): Rec<AnswerBody> =>
  record({
    concept: key(ATTESTATION_ANSWER),
    author: voter,
    stamp: at,
    entity: answerEntity(c.entity),
    refs: [{ role: 'answers', target: c.id }],
    body: { kind: 'token', nonce: c.body.nonce },
  });
