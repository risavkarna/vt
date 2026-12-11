/**
 * vt's concepts (plan task 1.1): the closed world every door admits (law H3). Each names its MACER
 * metatype and archetype. Upstream has no electoral metatype yet (ADR-0006); until the kernel gains
 * one, the election concepts are organisational and their electoral invariants are vt's own laws.
 *
 * The vote's drafts are a concept with an edit window and private drafts (ADR-0005): its window
 * rule comes from the election (its declared TSAs and how many must stamp), so the vote concepts are
 * made per election by `voteConcepts`.
 *
 * @module
 */

import { Registry, conceptKey, type Concept, type WindowRule } from '@cosys/meta';

const org = (
  name: string,
  archetype: Concept['archetype'],
  roles: readonly string[] = [],
): Concept => ({
  name,
  version: 1,
  metatype: 'organisational',
  archetype,
  roles,
});

/** The election record: immutable once written; a revision supersedes it (ADR-0003). */
export const ELECTION = org('election', 'categorical', ['supersedes']);
/** A person's request to be on the roll. */
export const REGISTRATION_REQUEST = org('registration_request', 'categorical');
/** An officer's decision on one request: the arrow p→a or p→r (law B4). */
export const REGISTRATION_DECISION = org('registration_decision', 'categorical', ['decides']);
/** An officer's signature on the roll-final seal (ADR-0004). */
export const ROLL_FINAL = org('roll_final', 'categorical', ['seals']);
/** A TSA's stamp on a witnessed event: the voters' window close, or polls closed (ADR-0003). */
export const WITNESS_STAMP = org('witness_stamp', 'categorical', ['seals']);
/** A voter's final vote, the only version that leaves the voter's devices (ADR-0005). */
export const FINAL_VOTE = org('final_vote', 'monoidal');
/** A block of final votes from one pool: votes and voters kept apart (law F2). */
export const VOTE_BLOCK = org('vote_block', 'monoidal');
/** An officer's signature on the result: the tally root for a revision (ADR-0004). */
export const RESULT_SEAL = org('result_seal', 'categorical', ['seals']);
/** The hash of the sealed final set, published to a durable store (ADR-0005 §6). */
export const ANCHOR = org('anchor', 'categorical', ['subject']);

const crypto = (
  name: string,
  archetype: Concept['archetype'],
  roles: readonly string[] = [],
): Concept => ({
  name,
  version: 1,
  metatype: 'cryptographic',
  archetype,
  roles,
});

/** A keyholder's DKG round-1 commitment and the transport key its round-2 shares are sealed to. */
export const DKG_COMMITMENT = crypto('dkg_commitment', 'categorical');
/** One round-2 share, sealed to its recipient keyholder: readable by that keyholder alone. */
export const DKG_SHARE = crypto('dkg_share', 'categorical');
/** A keyholder's statement of the group key it derived; the key exists when every keyholder agrees (F7). */
export const ELECTION_KEY = crypto('election_key', 'categorical', ['cosigns']);
/** A keyholder's released share, after polls closed are witnessed (F6). */
export const KEY_RELEASE = crypto('key_release', 'categorical');

/** The private vote drafts of one election: a window closed by its TSAs, drafts never shared. */
export const voteDraft = (window: WindowRule): Concept => ({
  ...org('vote_draft', 'categorical', ['strikes']),
  window,
  privateDrafts: true,
});

export const SHARED_CONCEPTS: readonly Concept[] = [
  ELECTION,
  REGISTRATION_REQUEST,
  REGISTRATION_DECISION,
  ROLL_FINAL,
  WITNESS_STAMP,
  DKG_COMMITMENT,
  DKG_SHARE,
  ELECTION_KEY,
  KEY_RELEASE,
  VOTE_BLOCK,
  RESULT_SEAL,
  ANCHOR,
];

/**
 * The registry a shared store admits. It declares neither drafts nor final votes, so a store refuses
 * both (law T9): a final vote lives only in the ephemeral pool until it is inside a vote block.
 */
export const sharedRegistry = (): Registry => new Registry(SHARED_CONCEPTS);

/** The registry a voter's own devices admit: the shared concepts and the drafts. */
export const voterRegistry = (window: WindowRule): Registry =>
  new Registry([...SHARED_CONCEPTS, voteDraft(window)]);

export const key = conceptKey;
