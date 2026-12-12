/**
 * vt's concepts (plan task 1.1): the closed world every door admits (law H3). Each names its MACER
 * metatype and archetype (ADR-37 §1, ADR-43): an election's records are `electoral`, keys, key shares
 * and their protocol messages `cryptographic`, and the network's governance `organisational`.
 *
 * Every table of upstream's schema maps to concepts here or says why it has none
 * (`src/schema/upstream-tables.ts`), by the rules of ADR-0001 as amended 2026-12-11: a row upstream
 * changes in place becomes a record that supersedes it, a row upstream deletes stays and a
 * `retraction` names it, a proposal and the act that carries it out are records of their own, and a value
 * upstream stores but can compute (a threshold reached, a user's history) is a view, not a record.
 *
 * The roles a record may carry besides the kernel's (`supersedes`, `retracts`, `strikes`, `cosigns`,
 * `seals`, `subject`): `of` names the entity it belongs to, `revises` the record a proposal would
 * change, `enacts` the proposal a record carries out, `answers` the invitation or challenge it
 * answers, `decides` the request it decides, and `closes` the proposal or duplicate it closes.
 *
 * Where a record may be held decides which registry admits it:
 *
 * - **shared**: replicated to every party of the network (`sharedRegistry`);
 * - **authority**: held by an authority's officers and never replicated past them, such as a
 *   registrant's private details (`authorityRegistry`);
 * - **device**: one party's own devices, never replicated: a user's task list (ADR-0001 decision
 *   4) and the voter's drafts (ADR-0005, `voterRegistry`).
 *
 * A final vote is in no registry: it lives only in the ephemeral pool until it is inside a vote
 * block (law T9). The vote's drafts have an edit window whose rule comes from the election (its
 * declared TSAs and how many must stamp), so the draft concept is made per election by `voteDraft`.
 *
 * @module
 */

import {
  Registry,
  conceptKey,
  type Archetype,
  type Concept,
  type Metatype,
  type WindowRule,
} from '@cosys/meta';

const concept = (
  name: string,
  metatype: Metatype,
  archetype: Archetype,
  roles: readonly string[] = [],
  extra: Partial<Concept> = {},
): Concept => ({ name, version: 1, metatype, archetype, roles, ...extra });

const org = (name: string, archetype: Archetype, roles: readonly string[] = []): Concept =>
  concept(name, 'organisational', archetype, roles);
const elect = (name: string, archetype: Archetype, roles: readonly string[] = []): Concept =>
  concept(name, 'electoral', archetype, roles);
const crypto = (name: string, archetype: Archetype, roles: readonly string[] = []): Concept =>
  concept(name, 'cryptographic', archetype, roles);

// ── The network and its governance (organisational) ──────────────────────────────────────────

/**
 * The network's settings: the founding record, then each applied revision superseding it. It is
 * `of` its primary authority.
 */
export const NETWORK = org('network', 'categorical', ['of', 'supersedes', 'enacts']);
/** A proposed revision of the network's settings, awaiting signatures. */
export const NETWORK_PROPOSAL = org('network_proposal', 'categorical', ['revises', 'supersedes']);
/** A proposed network revision closed: withdrawn, resent, or applied. */
export const NETWORK_PROPOSAL_CLOSE = org('network_proposal_close', 'categorical', ['closes']);
/** An authority: an organisation that runs elections. A revision supersedes it. */
export const AUTHORITY = org('authority', 'categorical', ['supersedes', 'enacts', 'answers']);
/** A proposed change to an authority's name, domain or image. */
export const AUTHORITY_PROPOSAL = org('authority_proposal', 'categorical', [
  'revises',
  'supersedes',
]);
/** One administration generation of an authority: its signature thresholds, from its effective time. */
export const ADMIN = org('admin', 'categorical', ['of', 'enacts', 'answers']);
/** A proposed next administration generation, with its whole officer roster. */
export const ADMIN_PROPOSAL = org('admin_proposal', 'categorical', ['of', 'supersedes']);
/** A generation stopped before it takes effect. */
export const ADMIN_CANCELLATION = org('admin_cancellation', 'categorical', ['cancels']);
/** A user holds a title and scopes in one administration generation. */
export const OFFICER = org('officer', 'categorical', ['of', 'enacts', 'answers']);
/** A signing session: an officer asks for signatures at one scope on one subject, and signs it. */
export const SIGNING_SESSION = org('signing_session', 'categorical', ['subject']);
/** One officer's signature on a session's subject. The signatures on a session grow by union. */
export const COSIGN = org('cosign', 'algebraic', ['cosigns']);
/** An invitation, approved by a session, for an authority, officer, keyholder or registrant. */
export const INVITATION = org('invitation', 'categorical', ['of', 'supersedes']);
/** The invitee's signed acceptance or refusal. */
export const INVITATION_ANSWER = org('invitation_answer', 'categorical', ['answers']);
/** An invitation withdrawn. */
export const INVITATION_CANCELLATION = org('invitation_cancellation', 'categorical', ['cancels']);
/** A person's profile in the network. A revision supersedes it. */
export const USER = org('user', 'categorical', ['supersedes', 'answers']);
/** An authority's intake policy, and each revision superseding it. */
export const INTAKE_POLICY = org('intake_policy', 'categorical', ['of', 'supersedes', 'enacts']);
/** A proposed intake policy revision, awaiting signatures. */
export const INTAKE_POLICY_PROPOSAL = org('intake_policy_proposal', 'categorical', [
  'revises',
  'supersedes',
]);
/** A peer node that may act for an authority in automated operations. */
export const AUTHORITY_PEER = org('authority_peer', 'categorical', ['of']);
/** A polling-place device an authority registers. */
export const POLLING_DEVICE = org('polling_device', 'categorical', ['of']);
/** An officer revokes one dashboard pairing. */
export const PAIRING_REVOCATION = org('pairing_revocation', 'categorical');
/** A record removed: it stays, and views leave it out (ADR-0001 decision 3). */
export const RETRACTION = org('retraction', 'categorical', ['retracts']);

// ── Keys, shares and their protocol (cryptographic) ──────────────────────────────────────────

/** A user's public signing key, with its curve and expiry. A retraction revokes it. */
export const USER_KEY = crypto('user_key', 'categorical', ['of']);
/** A user's public key for receiving sealed envelopes. A newer one supersedes it. */
export const USER_ENCRYPTION_KEY = crypto('user_encryption_key', 'categorical', [
  'of',
  'supersedes',
]);
/** A keyholder's signed binding of their key-generation key to the invitation they accepted. */
export const DKG_BINDING = crypto('dkg_binding', 'categorical', ['answers']);
/**
 * A keyholder's DKG round 0: the digest of the commitment and transport key it will reveal in round
 * 1, so no keyholder can choose its commitment after seeing the others' (upstream's commit-reveal).
 */
export const DKG_COMMIT = crypto('dkg_commit', 'categorical');
/** A keyholder's DKG round-1 commitment and the transport key its round-2 shares are sealed to. */
export const DKG_COMMITMENT = crypto('dkg_commitment', 'categorical');
/** One round-2 share, sealed to its recipient keyholder: readable by that keyholder alone. */
export const DKG_SHARE = crypto('dkg_share', 'categorical');
/**
 * A keyholder's complaint that a dealer's round-2 share to it does not open or does not match the
 * dealer's commitment. It reveals the complainant's transport secret for that attempt, so anyone can
 * open the share and judge; the attempt ends either way, and whoever was wrong is left out after.
 */
export const DKG_COMPLAINT = crypto('dkg_complaint', 'categorical');
/** A keyholder's DKG round 3 when every share to it opened and matched its dealer's commitment. */
export const DKG_ACK = crypto('dkg_ack', 'categorical');
/**
 * The election key, published once every keyholder of an attempt stated the same one in round 4
 * (F7): upstream's `ElectionKey` row. Whoever sees the agreement first writes it.
 */
export const DKG_RESULT = crypto('dkg_result', 'categorical');
/**
 * A keyholder's statement of the group key it derived, `of` an election revision; the key exists
 * when every keyholder agrees (F7), each statement co-signing the election.
 */
export const ELECTION_KEY = crypto('election_key', 'categorical', ['of', 'cosigns']);
/** A keyholder's released share, after polls closed are witnessed (F6). */
export const KEY_RELEASE = crypto('key_release', 'categorical', ['of']);
/** A bridge's public key an authority allows to submit registration requests for others. */
export const REGISTRATION_BRIDGE_KEY = crypto('registration_bridge_key', 'categorical', ['of']);

// ── Elections, the roll, the vote and the result (electoral) ─────────────────────────────────

/** The election record: immutable once written; a revision supersedes it (ADR-0003). */
export const ELECTION = elect('election', 'categorical', ['supersedes', 'enacts']);
/** A proposed election, awaiting signatures. A changed proposal supersedes it. */
export const ELECTION_PROPOSAL = elect('election_proposal', 'categorical', ['of', 'supersedes']);
/** An election's revised details: tags, instructions, timeline, keyholder threshold. */
export const ELECTION_REVISION = elect('election_revision', 'categorical', [
  'of',
  'supersedes',
  'enacts',
]);
/** A proposed election revision, awaiting signatures. */
export const ELECTION_REVISION_PROPOSAL = elect('election_revision_proposal', 'categorical', [
  'revises',
  'supersedes',
]);
/** A ballot an authority issues for an election, with its questions and options. */
export const BALLOT = elect('ballot', 'categorical', ['of', 'supersedes', 'enacts']);
/** A proposed ballot, with its questions and options, awaiting signatures. */
export const BALLOT_PROPOSAL = elect('ballot_proposal', 'categorical', [
  'of',
  'revises',
  'supersedes',
]);
/** A user is a keyholder for one election revision. A retraction removes them. */
export const KEYHOLDER = elect('keyholder', 'categorical', ['of', 'answers']);
/** A person's request to be on the roll, carrying their sealed details. It is `of` its election's
 * proposal (the registration ceremony, `election/ceremony.ts`). */
export const REGISTRATION_REQUEST = elect('registration_request', 'categorical', ['of']);
/** An officer's decision on one request: the arrow p→a or p→r, or closing a duplicate (law B4). */
export const REGISTRATION_DECISION = elect('registration_decision', 'categorical', [
  'decides',
  'closes',
]);
/** An authority-validated registration, binding the digests of its three tiers (law A5). */
export const REGISTRANT = elect('registrant', 'categorical', ['supersedes', 'enacts']);
/** A registrant's public fields. */
export const REGISTRANT_PUBLIC = elect('registrant_public', 'categorical', ['of']);
/** A registrant is on an election's roll. A retraction takes them off before the roll is final. */
export const ROLL_ENTRY = elect('roll_entry', 'categorical', ['of']);
/** An officer's signature on the roll-final seal (ADR-0004; vt's own, deviation X4). */
export const ROLL_FINAL = elect('roll_final', 'categorical', ['seals']);
/** A device asks to be associated with a registrant. It is `of` the registration request. */
export const ASSOCIATION_REQUEST = elect('association_request', 'categorical', ['of']);
/** A one-time challenge a device's attestation must answer. Kept after it is answered. */
export const ATTESTATION_CHALLENGE = concept(
  'attestation_challenge',
  'electoral',
  'ephemeral',
  ['of'],
  { retained: true },
);
/** A device's signed answer to an attestation challenge. */
export const ATTESTATION_ANSWER = elect('attestation_answer', 'categorical', ['answers']);
/** An officer's step on an association request: challenge, approve or refuse. Approving a new device
 * retracts the old device's association. */
export const ASSOCIATION_DECISION = elect('association_decision', 'categorical', ['decides']);
/** A device's voting key is associated with a registrant until an expiry. */
export const ASSOCIATION = elect('association', 'categorical', ['of', 'enacts', 'supersedes']);
/** Which registrant fields an election requires or allows, and in which tier. */
export const REGISTRATION_FIELD = elect('registration_field', 'categorical', ['of', 'supersedes']);
/** Which selective field an election lets be disclosed, and to whom. */
export const DISCLOSURE_POLICY = elect('disclosure_policy', 'categorical', ['of', 'supersedes']);
/** Whether an election requires device attestation to associate. */
export const ATTESTATION_POLICY = elect('attestation_policy', 'categorical', ['of', 'supersedes']);
/** How long registrant and association records stay valid for an election. */
export const VALIDITY_POLICY = elect('validity_policy', 'categorical', ['of', 'supersedes']);
/** A TSA's stamp on a witnessed event: the voters' window close, or polls closed (ADR-0003; X3). */
export const WITNESS_STAMP = elect('witness_stamp', 'categorical', ['seals']);
/** A TSA an officer declares for an election proposal: its name and key (X3). */
export const ELECTION_WITNESS = elect('election_witness', 'categorical', ['of']);
/** A voter's final vote, the only version that leaves the voter's devices (ADR-0005). */
export const FINAL_VOTE = elect('final_vote', 'monoidal');
/** A block of final votes from one pool: votes and voters kept apart (law F2). */
export const VOTE_BLOCK = elect('vote_block', 'monoidal');
/** A voter's signed consent that their vote is in a block, by an associated device key (H6). */
export const VOTE_BLOCK_VOTER = elect('vote_block_voter', 'categorical', ['of']);
/** The published tally of one election revision. */
export const ELECTION_TALLY = elect('election_tally', 'numerical', ['of']);
/** An officer's signature on the result: the tally root for a revision (ADR-0004; X4). */
export const RESULT_SEAL = elect('result_seal', 'categorical', ['seals']);
/** A proposal that the authority certify an election's tally, positively or negatively. */
export const CERTIFICATION_PROPOSAL = elect('certification_proposal', 'categorical', ['of']);
/** The authority's certification of an election's tally. */
export const CERTIFICATION = elect('certification', 'categorical', ['of', 'enacts']);
/** The hash of the sealed final set, published to a durable store (ADR-0005 §6; X5). */
export const ANCHOR = elect('anchor', 'categorical', ['subject']);

// ── Held by an authority's officers only ─────────────────────────────────────────────────────

/** A registrant's private details, sealed to the officers. */
export const REGISTRANT_PRIVATE = elect('registrant_private', 'categorical', ['of']);
/** A registrant's selectively disclosable fields, as a salted-leaf set. */
export const REGISTRANT_SELECTIVE = elect('registrant_selective', 'categorical', ['of']);
/** The device attestation behind an association. */
export const ASSOCIATION_PRIVATE = elect('association_private', 'categorical', ['of']);
/** An officer viewed some of a registrant's private fields. */
export const ACCESS_EVENT = org('access_event', 'categorical', ['of']);
/** The authority's verifier passed or failed one device attestation. */
export const ATTESTATION_VERDICT = elect('attestation_verdict', 'categorical', ['of']);

// ── One party's own devices ──────────────────────────────────────────────────────────────────

/** A to-do on one user's devices: co-sign a session, release a share. Not kept (ADR-0001 dec. 4). */
export const TASK = concept('task', 'organisational', 'ephemeral', ['of'], { retained: false });

/** The private vote drafts of one election: a window closed by its TSAs, drafts never shared. */
export const voteDraft = (window: WindowRule): Concept => ({
  ...elect('vote_draft', 'categorical', ['strikes']),
  window,
  privateDrafts: true,
});

// ── The registries ───────────────────────────────────────────────────────────────────────────

/** Replicated to every party of the network. */
export const SHARED_CONCEPTS: readonly Concept[] = [
  NETWORK,
  NETWORK_PROPOSAL,
  NETWORK_PROPOSAL_CLOSE,
  AUTHORITY,
  AUTHORITY_PROPOSAL,
  ADMIN,
  ADMIN_PROPOSAL,
  ADMIN_CANCELLATION,
  OFFICER,
  SIGNING_SESSION,
  COSIGN,
  INVITATION,
  INVITATION_ANSWER,
  INVITATION_CANCELLATION,
  USER,
  INTAKE_POLICY,
  INTAKE_POLICY_PROPOSAL,
  AUTHORITY_PEER,
  POLLING_DEVICE,
  PAIRING_REVOCATION,
  RETRACTION,
  USER_KEY,
  USER_ENCRYPTION_KEY,
  DKG_BINDING,
  DKG_COMMIT,
  DKG_COMMITMENT,
  DKG_SHARE,
  DKG_COMPLAINT,
  DKG_ACK,
  ELECTION_KEY,
  DKG_RESULT,
  KEY_RELEASE,
  REGISTRATION_BRIDGE_KEY,
  ELECTION,
  ELECTION_PROPOSAL,
  ELECTION_REVISION,
  ELECTION_REVISION_PROPOSAL,
  BALLOT,
  BALLOT_PROPOSAL,
  KEYHOLDER,
  REGISTRATION_REQUEST,
  REGISTRATION_DECISION,
  REGISTRANT,
  REGISTRANT_PUBLIC,
  ROLL_ENTRY,
  ROLL_FINAL,
  ASSOCIATION_REQUEST,
  ATTESTATION_CHALLENGE,
  ATTESTATION_ANSWER,
  ASSOCIATION_DECISION,
  ASSOCIATION,
  REGISTRATION_FIELD,
  DISCLOSURE_POLICY,
  ATTESTATION_POLICY,
  VALIDITY_POLICY,
  WITNESS_STAMP,
  ELECTION_WITNESS,
  VOTE_BLOCK,
  VOTE_BLOCK_VOTER,
  ELECTION_TALLY,
  RESULT_SEAL,
  CERTIFICATION_PROPOSAL,
  CERTIFICATION,
  ANCHOR,
];

/** Held by an authority's officers, never replicated past them. */
export const AUTHORITY_CONCEPTS: readonly Concept[] = [
  REGISTRANT_PRIVATE,
  REGISTRANT_SELECTIVE,
  ASSOCIATION_PRIVATE,
  ACCESS_EVENT,
  ATTESTATION_VERDICT,
];

/** Kept on one party's own devices. */
export const DEVICE_CONCEPTS: readonly Concept[] = [TASK];

/**
 * vt's own concepts, which no upstream table holds, each under the deviation row that brings it
 * (`docs/spec/deviations.md`): witnessed deadlines (X3), quorum seals (X4), and the time-based vote
 * (X5).
 */
export const VT_OWN: Readonly<Record<string, 'X3' | 'X4' | 'X5'>> = {
  witness_stamp: 'X3',
  election_witness: 'X3',
  roll_final: 'X4',
  result_seal: 'X4',
  anchor: 'X5',
  vote_draft: 'X5',
  final_vote: 'X5',
};

/**
 * The registry a shared store admits. It declares neither drafts nor final votes, nor what an
 * authority or a device keeps to itself, so a shared store refuses all of those (laws H3, T9).
 */
export const sharedRegistry = (): Registry => new Registry(SHARED_CONCEPTS);

/** The registry an authority's officers' stores admit: the shared concepts and their own. */
export const authorityRegistry = (): Registry =>
  new Registry([...SHARED_CONCEPTS, ...AUTHORITY_CONCEPTS]);

/** The registry a voter's own devices admit: the shared concepts, their tasks and the drafts. */
export const voterRegistry = (window: WindowRule): Registry =>
  new Registry([...SHARED_CONCEPTS, ...DEVICE_CONCEPTS, voteDraft(window)]);

export const key = conceptKey;
