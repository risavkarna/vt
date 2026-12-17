/**
 * Re-association's records (track 3, upstream's `reassociation/` driver and workflows'
 * `continuity.ts`, read at a8b3835): a voter's device asks to take over a registration it lost,
 * with its registration code or its identity as evidence, and an officer decides.
 *
 * A re-association request is an `association_request` whose registrant is not yet known
 * (upstream's `reassociation-unresolved`). It carries the device's key, so an officer who has not
 * seen the device can check it, and its evidence sealed to an officer's intake key, as a
 * registration's answers are; it is `of` that intake key's record. An officer's approval is a `c`
 * step that names the registrant it resolved, with a challenge; the answered challenge is accepted
 * as any device's is, and the association it enacts supersedes the registrant's earlier ones. A
 * rejection is an `r` step with upstream's reason.
 *
 * At registration the voter seals its registration code into the request, with its signature
 * binding the code to the request id, so an officer can match a code later without the voter's
 * key (upstream's `registrationCodeBindingDigest`).
 *
 * @module
 */

import { bytesToHex, hexToBytes, sha256Bytes, sign } from '@cosys/crypto';
import type { Rec } from '@cosys/meta';

import { ASSOCIATION_DECISION, ASSOCIATION_REQUEST, key } from '../concepts';
import { verifyEd25519 } from '../ed25519';
import { record } from '../records';
import type { Envelope } from './ceremony';

/** Upstream's `REASSOCIATION_UNRESOLVED_REGISTRANT_ID` and `REASSOCIATION_NOT_APPROVED_REASON`. */
export const UNRESOLVED = 'reassociation-unresolved';
export const NOT_APPROVED = 'reassociation-not-approved';
/** Upstream's `REASSOCIATION_MAX_CANDIDATES`. */
export const MAX_CANDIDATES = 10;
const BINDING_DOMAIN = 'votetorrent/registration-code-binding/v1';
const DOMAIN = 'votetorrent/registration-code/v1';
const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

/** The fields upstream's identity evidence takes, in its order (`IDENTITY_FALLBACK_FIELD_ORDER`). */
export const IDENTITY_FIELDS = [
  'firstName',
  'lastName',
  'dob',
  'email',
  'phone',
  'addressLine1',
  'addressLine2',
  'addressLine3',
] as const;

export interface IdentityField {
  readonly name: string;
  readonly value: string;
}

/** What a re-association's envelope holds: exactly one kind of evidence. */
export type Evidence =
  | { readonly kind: 'code'; readonly code: string }
  | { readonly kind: 'identity'; readonly fields: readonly IdentityField[] };

export interface ReassociationBody {
  readonly authority: string;
  readonly request: string;
  readonly deviceKey: string;
  readonly key: string;
  readonly sealedTo: string;
  readonly envelope: Envelope;
}

export const REASSOCIATION_FIELDS = [
  'authority',
  'request',
  'deviceKey',
  'key',
  'sealedTo',
  'envelope',
];

/** An officer's step on a re-association names the registrant it resolved (`''` to reject). */
export interface ReassociationStepBody {
  readonly status: 'c' | 'a' | 'r';
  readonly refusal: string;
  readonly registrant: string;
}

export const reassociationEntity = (authority: string, request: string): string =>
  `reassociation/${authority}/${request}`;

export const isReassociation = (r: Rec): r is Rec<ReassociationBody> =>
  r.concept === key(ASSOCIATION_REQUEST) &&
  typeof (r.body as { authority?: unknown } | null)?.authority === 'string';

/** The voter's device asks to be associated again, with its evidence sealed to `intakeKey`. */
export const reassociationRequest = (
  voter: string,
  intakeKey: Rec,
  body: ReassociationBody,
  at: number,
): Rec<ReassociationBody> =>
  record({
    concept: key(ASSOCIATION_REQUEST),
    author: voter,
    stamp: at,
    entity: reassociationEntity(body.authority, body.request),
    refs: [{ role: 'of', target: intakeKey.id }],
    body,
  });

/** An officer's step on a re-association request. */
export const decideReassociation = (
  officer: string,
  request: Rec<ReassociationBody>,
  body: ReassociationStepBody,
  at: number,
): Rec<ReassociationStepBody> =>
  record({
    concept: key(ASSOCIATION_DECISION),
    author: officer,
    stamp: at,
    entity: `${request.entity}/decision`,
    refs: [{ role: 'decides', target: request.id }],
    body,
  });

/** Upstream's `registrationCodeBindingDigest`. */
export const bindingDigest = (requestId: string, code: string): Uint8Array =>
  sha256Bytes(new TextEncoder().encode(`${BINDING_DOMAIN}\n${requestId}\n${code}`));

/** The voter's signature binding its code to its registration request id, in hex. */
export const bindCode = (requestId: string, code: string, secret: Uint8Array): string =>
  bytesToHex(sign(bindingDigest(requestId, code), secret));

/** Whether a binding verifies against the key the approved request carried. Never throws. */
export function bindingHolds(requestId: string, code: string, sig: string, key: string): boolean {
  try {
    return verifyEd25519(hexToBytes(sig), bindingDigest(requestId, code), hexToBytes(key));
  } catch {
    return false;
  }
}

/** Upstream's `normalizeRegistrationCode`: case and the ambiguous letters folded, dashes dropped. */
export function normalizeCode(raw: string): string | undefined {
  const folded = raw
    .trim()
    .toUpperCase()
    .replace(/[\s-]/g, '')
    .replace(/[OIL]/g, (c) => ({ O: '0', I: '1', L: '1' })[c] ?? c);
  return /^[0-9ABCDEFGHJKMNPQRSTVWXYZ]{10}$/.test(folded) ? folded : undefined;
}

const normName = (n: string): string => n.trim().toLowerCase();
const normValue = (v: string): string =>
  v.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();

/** Upstream's `rankIdentityCandidates`, over each approved registrant's own identity record. */
export function rankCandidates(
  fields: readonly IdentityField[],
  records: readonly { readonly registrantId: string; readonly record: readonly IdentityField[] }[],
): { registrantId: string; matched: string[] }[] {
  const submitted = new Map(fields.map((f) => [normName(f.name), normValue(f.value)]));
  return records
    .map(({ registrantId, record: rec }) => ({
      registrantId,
      matched: rec
        .filter((f) => submitted.get(normName(f.name)) === normValue(f.value))
        .map((f) => f.name),
    }))
    .filter((c) => c.matched.length > 0)
    .sort(
      (a, b) =>
        b.matched.length - a.matched.length ||
        (a.registrantId < b.registrantId ? -1 : a.registrantId > b.registrantId ? 1 : 0),
    )
    .slice(0, MAX_CANDIDATES);
}

/** Upstream's `REGISTRATION_CODE_ALPHABET` and `REGISTRATION_CODE_LENGTH`. */
export const REGISTRATION_CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const REGISTRATION_CODE_LENGTH = 10;

/** Upstream's `encodeRegistrationCodeBits`: the first 50 bits, five at a time. */
export function encodeCode(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < REGISTRATION_CODE_LENGTH * 5; i += 5) {
    let v = 0;
    for (let j = i; j < i + 5; j++) v = (v << 1) | ((bytes[j >> 3]! >> (7 - (j & 7))) & 1);
    out += REGISTRATION_CODE_ALPHABET[v];
  }
  return out;
}

/** Upstream's `deriveRegistrationCodeWith`, signed by the voter's identity key. */
export function registrationCode(registrantId: string, secret: Uint8Array): string {
  const digest = sha256Bytes(enc(`${DOMAIN}\n${registrantId}`));
  const sig = sign(digest, secret);
  const material = sha256Bytes(new Uint8Array([...enc(`${DOMAIN}/code`), ...sig]));
  return encodeCode(material);
}
