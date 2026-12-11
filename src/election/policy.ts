/**
 * An election's registration policy (plan track 3, upstream `@votetorrent/workflows/authority`
 * `registration-policy.ts` and `RegistrationEngine`'s policy rows, read at a8b3835): which questions
 * it asks (`REGISTRATION_FIELD`), to whom a selective answer may be disclosed (`DISCLOSURE_POLICY`)
 * and whether a device must attest to associate (`ATTESTATION_POLICY`).
 *
 * Upstream keeps each as a row it inserts, deletes or replaces under the authority's `mel` scope.
 * vt keeps every record (ADR-0001): a removal is a `retraction` that names the record it removes,
 * and the attestation requirement, one per election, is a record that supersedes the one before.
 * Changing a question or an audience is what upstream does, a removal and then an addition, so the
 * stored name takes the casing of the latest write and each part is signed.
 *
 * The view is a fold over those records: a question or a disclosure stands while no retraction
 * names it; the attestation requirement is the latest record that nothing supersedes or retracts.
 * Names compare without case, as upstream's workflow compares them, and the lists come in
 * upstream's row order, by name in code units.
 *
 * @module
 */

import { targets, type PenLog, type Rec } from '@cosys/meta';

import {
  ATTESTATION_POLICY,
  DISCLOSURE_POLICY,
  ELECTION_PROPOSAL,
  REGISTRATION_FIELD,
  RETRACTION,
  key,
} from '../concepts';
import { record } from '../records';
import {
  fieldEntity,
  type ElectionProposalBody,
  type FieldBody,
  type Requirement,
  type Tier,
} from './setup';

export type Audience = 'district' | 'everyone';
export const AUDIENCES: readonly Audience[] = ['district', 'everyone'];

export interface DisclosureBody {
  readonly election: string;
  readonly fieldName: string;
  readonly audience: Audience;
}

export interface AttestationBody {
  readonly election: string;
  readonly attestationRequired: boolean;
}

/** What a retraction carries: only the record it names. */
export type RetractionBody = Readonly<Record<string, never>>;

/** The concepts a policy retraction may name. */
export const RETRACTABLE: readonly string[] = [
  key(REGISTRATION_FIELD),
  key(DISCLOSURE_POLICY),
  key(ATTESTATION_POLICY),
];

export const disclosureEntity = (proposalEntity: string, fieldName: string): string =>
  `${proposalEntity}/disclosure/${fieldName}`;
export const attestationEntity = (proposalEntity: string): string =>
  `${proposalEntity}/attestation`;
export const retractionEntity = (target: Rec): string => `${target.entity}/retraction`;

/** The current proposal of an election, if the log holds it. */
export function proposalOf(log: PenLog, election: string): Rec<ElectionProposalBody> | undefined {
  return log
    .records()
    .filter(
      (r): r is Rec<ElectionProposalBody> =>
        r.concept === key(ELECTION_PROPOSAL) &&
        (r.body as ElectionProposalBody).election === election,
    )
    .sort((a, b) => b.stamp - a.stamp || (a.id < b.id ? 1 : -1))[0];
}

export function addField(
  officer: string,
  proposal: Rec<ElectionProposalBody>,
  q: Omit<FieldBody, 'election'>,
  at: number,
): Rec<FieldBody> {
  return record({
    concept: key(REGISTRATION_FIELD),
    author: officer,
    stamp: at,
    entity: fieldEntity(proposal.entity, q.fieldName),
    refs: [{ role: 'of', target: proposal.id }],
    body: {
      election: proposal.body.election,
      fieldName: q.fieldName,
      tier: q.tier,
      requirement: q.requirement,
    },
  });
}

export function addDisclosure(
  officer: string,
  proposal: Rec<ElectionProposalBody>,
  fieldName: string,
  audience: Audience,
  at: number,
): Rec<DisclosureBody> {
  return record({
    concept: key(DISCLOSURE_POLICY),
    author: officer,
    stamp: at,
    entity: disclosureEntity(proposal.entity, fieldName),
    refs: [{ role: 'of', target: proposal.id }],
    body: { election: proposal.body.election, fieldName, audience },
  });
}

/** The attestation requirement, superseding the one standing (if any). */
export function setAttestation(
  officer: string,
  proposal: Rec<ElectionProposalBody>,
  required: boolean,
  standing: Rec | undefined,
  at: number,
): Rec<AttestationBody> {
  return record({
    concept: key(ATTESTATION_POLICY),
    author: officer,
    stamp: at,
    entity: attestationEntity(proposal.entity),
    refs: [
      { role: 'of', target: proposal.id },
      ...(standing ? [{ role: 'supersedes', target: standing.id }] : []),
    ],
    body: { election: proposal.body.election, attestationRequired: required },
  });
}

/** A retraction of one policy record. */
export function retract(officer: string, target: Rec, at: number): Rec<RetractionBody> {
  return record({
    concept: key(RETRACTION),
    author: officer,
    stamp: at,
    entity: retractionEntity(target),
    refs: [{ role: 'retracts', target: target.id }],
    body: {},
  });
}

export interface PolicyView {
  readonly fields: readonly Rec<FieldBody>[];
  readonly disclosures: readonly Rec<DisclosureBody>[];
  readonly attestation: Rec<AttestationBody> | undefined;
}

const byName = <B extends { fieldName: string }>(a: Rec<B>, b: Rec<B>): number =>
  a.body.fieldName < b.body.fieldName ? -1 : a.body.fieldName > b.body.fieldName ? 1 : 0;

/** The policy that stands for an election: every record of it that no retraction names. */
export function policyOf(log: PenLog, election: string): PolicyView {
  const rs = log.records();
  const gone = new Set<string>();
  for (const r of rs)
    if (r.concept === key(RETRACTION)) for (const t of targets(r, 'retracts')) gone.add(t);
  const mine = <B>(concept: string): Rec<B>[] =>
    rs.filter(
      (r): r is Rec<B> =>
        r.concept === concept &&
        (r.body as { election?: unknown }).election === election &&
        !gone.has(r.id),
    );
  // A requirement superseded stays superseded when the one after it is retracted: removing the
  // requirement reverts to the default, as upstream's delete of its one row does.
  const superseded = new Set<string>();
  for (const a of rs)
    if (a.concept === key(ATTESTATION_POLICY))
      for (const t of targets(a, 'supersedes')) superseded.add(t);
  const attestations = mine<AttestationBody>(key(ATTESTATION_POLICY));
  const heads = attestations
    .filter((a) => !superseded.has(a.id))
    .sort((a, b) => b.stamp - a.stamp || (a.id < b.id ? 1 : -1));
  return {
    fields: mine<FieldBody>(key(REGISTRATION_FIELD)).sort(byName),
    disclosures: mine<DisclosureBody>(key(DISCLOSURE_POLICY)).sort(byName),
    attestation: heads[0],
  };
}

/** The standing record whose name matches `name` without case, as upstream's workflow finds it. */
export const named = <B extends { fieldName: string }>(
  rs: readonly Rec<B>[],
  name: string,
): Rec<B> | undefined => rs.find((r) => r.body.fieldName.toLowerCase() === name.toLowerCase());

/** Upstream's `reconcilePolicyState`: disclosures with no selective question, and the reverse. */
export function reconcile(view: PolicyView): {
  readonly orphanDisclosures: readonly {
    fieldName: string;
    reason: 'field-absent' | 'field-not-selective';
  }[];
  readonly audienceLessSelectiveFields: readonly string[];
} {
  const lower = (s: string): string => s.toLowerCase();
  const all = new Set(view.fields.map((f) => lower(f.body.fieldName)));
  const selective = new Set(
    view.fields.filter((f) => f.body.tier === 'selective').map((f) => lower(f.body.fieldName)),
  );
  const disclosed = new Set(view.disclosures.map((d) => lower(d.body.fieldName)));
  return {
    orphanDisclosures: view.disclosures
      .filter((d) => !selective.has(lower(d.body.fieldName)))
      .map((d) => ({
        fieldName: d.body.fieldName,
        reason: all.has(lower(d.body.fieldName)) ? 'field-not-selective' : 'field-absent',
      })),
    audienceLessSelectiveFields: view.fields
      .filter((f) => f.body.tier === 'selective' && !disclosed.has(lower(f.body.fieldName)))
      .map((f) => f.body.fieldName),
  };
}

export type { Requirement, Tier };
