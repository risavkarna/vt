/**
 * Every table of upstream VoteTorrent's schema (tda `upstream/gotchoices/votetorrent/`, commit a8b3835),
 * and what vt does with it (plan task 1.1). `pen` is what the upstream table declares: `both` refuses
 * every update and delete (`check on update (false)` and `check on delete (false)`), `update` or
 * `delete` only one of them, `guarded` allows updates that pass a check (a status transition), `none`
 * declares neither.
 *
 * A table maps to the concepts that hold its facts (`src/concepts.ts`), or says why it has none. The
 * rules are ADR-0001's, as amended 2026-12-11:
 *
 * - a row upstream changes in place is a record that supersedes the one before;
 * - a row upstream deletes stays, and a `retraction` names it, so such a table maps to `retraction`
 *   too;
 * - a proposal and the act that carries it out are records of their own;
 * - a table that holds part of one fact (a ballot's questions and options, an administration's
 *   roster, a task's kind) maps to the concept of that fact;
 * - a value upstream stores but vt can compute from records it keeps (a threshold reached, a user's
 *   history, a counter) is a view, so the table has no concept.
 *
 * The test fails if upstream's schema gains a table this list does not name, if a table maps to a
 * concept vt does not declare, or if vt declares a concept no table holds and no deviation brings.
 *
 * @module
 */

export type Pen = 'both' | 'update' | 'delete' | 'guarded' | 'none';

/** A table whose facts vt keeps, as records of these concepts (by key). */
export interface Mapped {
  readonly pen: Pen;
  readonly concepts: readonly string[];
}

/** A table vt keeps no records for, and why. */
export interface Unmapped {
  readonly pen: Pen;
  readonly none: string;
}

export type UpstreamTable = Mapped | Unmapped;

const to = (pen: Pen, ...concepts: string[]): Mapped => ({
  pen,
  concepts: concepts.map((c) => `${c}@1`),
});
const none = (pen: Pen, why: string): Unmapped => ({ pen, none: why });

export const UPSTREAM_TABLES: Readonly<Record<string, UpstreamTable>> = {
  TidHighWater: none(
    'none',
    'A high-water mark for the counters upstream names rows by. vt names a record by its content id, so there is no counter to keep.',
  ),
  Network: to('delete', 'network'),
  Authority: to('delete', 'authority'),
  Admin: to('guarded', 'admin'),
  AdminCancellation: to('both', 'admin_cancellation'),
  Officer: to('both', 'officer'),
  AdminSigning: to('both', 'signing_session'),
  OfficerSignature: to('both', 'cosign'),
  AdminSignature: none(
    'both',
    "Marks that a signing session reached its threshold. vt computes that from the session's cosign records and the administration's thresholds.",
  ),
  ProposedNetwork: to('none', 'network_proposal'),
  RevisionCancellation: to('both', 'network_proposal_close'),
  ProposedAuthority: to('guarded', 'authority_proposal'),
  ProposedAdmin: to('guarded', 'admin_proposal'),
  ProposedOfficer: to('delete', 'admin_proposal'),
  ProposedOfficerUser: none(
    'delete',
    "Never written upstream: vote-engine keeps a proposed officer's user on ProposedOfficer instead (authority-engine.ts, 57-13), and vt's admin_proposal names each officer's user in its roster.",
  ),
  InviteSlot: to('both', 'invitation'),
  InviteResult: to('both', 'invitation_answer'),
  InviteCancellation: to('both', 'invitation_cancellation'),
  User: to('delete', 'user'),
  UserKey: to('update', 'user_key', 'retraction'),
  UserEncryptionKey: to('both', 'user_encryption_key'),
  UserEvent: none(
    'both',
    "A user's own history of renames and key changes. vt keeps every user and user_key record and every retraction, so that history is a view over them.",
  ),
  Election: to('both', 'election'),
  ProposedElection: to('none', 'election_proposal'),
  ElectionRevision: to('delete', 'election_revision'),
  ProposedElectionRevision: to('none', 'election_revision_proposal'),
  Ballot: to('guarded', 'ballot'),
  ProposedBallot: to('guarded', 'ballot_proposal'),
  Question: to('guarded', 'ballot'),
  ProposedQuestion: to('guarded', 'ballot_proposal'),
  Option: to('guarded', 'ballot'),
  ProposedOption: to('guarded', 'ballot_proposal'),
  Keyholder: to('none', 'keyholder', 'retraction'),
  KeyholderDkgBinding: to('both', 'dkg_binding'),
  KeyholderDkgMessage: to(
    'both',
    'dkg_commit',
    'dkg_commitment',
    'dkg_share',
    'dkg_ack',
    'dkg_complaint',
    'election_key',
  ),
  ElectionKey: to('both', 'dkg_result'),
  KeyholderShareRelease: to('both', 'key_release'),
  Task: to('guarded', 'task'),
  ReleaseKeyTaskExtension: to('none', 'task'),
  NetworkSignatureTaskExtension: to('guarded', 'task'),
  AuthoritySignatureTaskExtension: to('guarded', 'task'),
  AdminSignatureTaskExtension: to('guarded', 'task'),
  ElectionSignatureTaskExtension: to('guarded', 'task'),
  ElectionRevisionSignatureTaskExtension: to('guarded', 'task'),
  BallotSignatureTaskExtension: to('guarded', 'task'),
  RegistrantSignatureTaskExtension: to('guarded', 'task'),
  AssociationSignatureTaskExtension: to('guarded', 'task'),
  OnboardingTaskExtension: to('none', 'task'),
  Onboarding: none(
    'both',
    'A placeholder upstream: it holds only an id, its columns are a TODO in the schema, and nothing in vote-engine writes it.',
  ),
  RegistrationBridgeKey: to('delete', 'registration_bridge_key', 'retraction'),
  AuthorityIntakePolicy: to('both', 'intake_policy', 'intake_policy_proposal'),
  RegistrationRequest: to('delete', 'registration_request'),
  RegistrationRequestStaging: to('both', 'registration_request'),
  RegistrationDecision: to('both', 'registration_decision'),
  AssociationRequest: to('delete', 'association_request'),
  AssociationRequestStaging: to('both', 'association_request'),
  AssociationAttestationStaging: to('both', 'attestation_answer'),
  AssociationDecision: to('both', 'association_decision'),
  Registrant: to('delete', 'registrant'),
  RegistrantPublic: to('both', 'registrant_public'),
  RegistrantPrivate: to('both', 'registrant_private'),
  RegistrantSelective: to('both', 'registrant_selective'),
  ElectionRegistrant: to('update', 'roll_entry', 'retraction'),
  AttestationChallenge: to('update', 'attestation_challenge'),
  Association: to('update', 'association', 'retraction'),
  AssociationPrivate: to('both', 'association_private'),
  AuthorityPeer: to('update', 'authority_peer', 'retraction'),
  PollingDevice: to('update', 'polling_device', 'retraction'),
  RegistrantAccessEvent: to('both', 'access_event'),
  AttestationVerdict: to('both', 'attestation_verdict'),
  ElectionRegistrationField: to('guarded', 'registration_field', 'retraction'),
  ElectionDisclosurePolicy: to('guarded', 'disclosure_policy', 'retraction'),
  ElectionAttestationPolicy: to('guarded', 'attestation_policy', 'retraction'),
  ElectionRecordValidityPolicy: to('guarded', 'validity_policy'),
  VoteBlock: to('both', 'vote_block'),
  VoteBlockVoter: to('both', 'vote_block_voter'),
  ElectionCertificationProposal: to('both', 'certification_proposal'),
  ElectionCertification: to('both', 'certification'),
  ElectionTally: to('both', 'election_tally'),
  DashboardPairingRevocation: to('both', 'pairing_revocation'),
};
