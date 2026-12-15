/**
 * The closed vocabulary of claims an assertion may make, and a guard for it.
 *
 * @module
 */

/**
 * What an assertion may claim (ADR-23 §5; PLAN M20-1, the starting set confirmed by the founder on
 * 2026-10-21).
 *
 * An assertion is a hyperedge about a hyperedge: a signed row whose `subject` refs name what it is
 * about. The vocabulary is closed and **no claim carries a number, a rank or a score**, and no code
 * computes one from assertions (AGENTS.md C6; ADR-20 §10). Who may make which claim is decided by
 * the key that signs, not by this list; the `assert` kind that carries one is PLAN M20-4.
 *
 * - `licensed_clinic`, `bridge_of`, `revoked`: an operator's directory signer about a clinic, a
 *   bridge, or a listing it withdraws.
 * - `operated_by`: which operator runs a host or a bridge.
 * - `paired_with`, read two ways (ADR-23 §5 as amended 2026-11-06): **between two units, a pairing**,
 *   which stands once both ends have signed (ADR-16 §6 as amended); **for a cohort, a membership**,
 *   the cohort key's word alone (ADR-24 §2, founder F4), though delivery to a member still needs a
 *   pairing both ends made. A clinic asserts it about its own patients and nothing else (ADR-23
 *   call 3, 2026-10-21).
 * - `same_as`: two keys, one person (ADR-18 §1's account after a restore).
 * - `witnessed`: a holder's log entry (ADR-17 §4a).
 * - `vetted_by` (2026-10-30, ADR-25 §3): an operator's directory signer about a key it invited
 *   to the public posts app, after the operator's published vetting standard. It says the
 *   operator knows who holds the key and says nothing about who that is; it may carry the
 *   redistribution licence (`ASSERT_LICENCES`). Never signed by a health unit (ADR-25 §7), which
 *   `@cosys/peer`'s `verifyAssertion` already holds a clinic to.
 * - `sink_for` (2026-11-11, ADR-27 §4, founder call 3; PLAN M28-1): an operator appointing a
 *   segment sink. Its subject is the sink's key, its signer the operator's key that answers for the
 *   segment, and it names one purpose from the closed list (`SINK_PURPOSES`: security, analytics,
 *   audits). Every appointment ends by `revoked`.
 * - `rotated` (2026-11-11, founder; ADR-24 §2 as amended): a cohort's key retiring itself for a new
 *   one. Its signer is the old key, its subject the new key. From then on the old key's
 *   memberships name nobody, so a former holder of it adds no one; the rotating holder re-signs
 *   the members it keeps under the new key and hands the new key to the holders it keeps.
 */
export const ASSERT_CLAIMS = [
  'licensed_clinic',
  'operated_by',
  'bridge_of',
  'paired_with',
  'revoked',
  'same_as',
  'witnessed',
  'vetted_by',
  'sink_for',
  'rotated',
] as const;

/**
 * What a `vetted_by` assertion may grant beside the vetting (ADR-25 §3, Accepted 2026-10-30), a
 * closed list like the claims and, like them, no number. `redistribution`: a paired clinic may
 * carry this profile's public posts to its patients as clinic-approved education (ADR-20 §16),
 * attributed, under the operator's published terms. Absent is not granted: a post from a profile
 * without it may be referenced and not carried.
 */
export const ASSERT_LICENCES = ['redistribution'] as const;

/** One of `ASSERT_LICENCES`. */
export type AssertLicence = (typeof ASSERT_LICENCES)[number];

/** One of `ASSERT_CLAIMS`. */
export type AssertClaim = (typeof ASSERT_CLAIMS)[number];

/** Whether `value` is one of `ASSERT_CLAIMS`. */
export function isAssertClaim(value: string): value is AssertClaim {
  return (ASSERT_CLAIMS as readonly string[]).includes(value);
}

/**
 * Who may sign a claim (ADR-23 §5 as amended 2026-11-06; PLAN M50-5).
 *
 * - `directory`: a key the receiver pins as a directory signer (the build's pinned keys, or an
 *   operator's directory key a reader believes).
 * - `operator`: the operator key a directory entry names; a host's or a bridge's own key never
 *   vouches for who runs it.
 * - `unit`: any unit's key; the receiver decides where the claim is used whether it believes that
 *   unit about it. A `revoked` counts only from the key that signed what it revokes, which the
 *   receiver checks against the assertion it names (the family's, a bridge's pairing).
 */
export type ClaimSigner = 'directory' | 'operator' | 'unit';

/**
 * **The signer table** (PLAN M50-5), checked by `@cosys/peer`'s `verifyAssertion`: who may sign each
 * claim, and whether the claim may be about its own signer. **No claim counts when its signer is its
 * subject**, but `same_as`, two keys of one person, which only one of those keys can sign. A key that
 * signs without a person behind it (a bridge's instance key, ADR-27 §4's `sink_for`) counts only
 * through its operator's assertion; `sink_for` and the operator's host list take their signer rules
 * from this table when they land (M28-1, M28-S2).
 */
export const CLAIM_SIGNERS: {
  readonly [C in AssertClaim]: { readonly signer: ClaimSigner; readonly aboutItself: boolean };
} = {
  licensed_clinic: { signer: 'directory', aboutItself: false },
  bridge_of: { signer: 'directory', aboutItself: false },
  vetted_by: { signer: 'directory', aboutItself: false },
  // The operator key that answers for the sink signs it, never the sink's own (ADR-27 §4, rule 2;
  // ADR-23 §5 as amended 2026-11-06; PLAN M28-1).
  sink_for: { signer: 'operator', aboutItself: false },
  operated_by: { signer: 'operator', aboutItself: false },
  paired_with: { signer: 'unit', aboutItself: false },
  revoked: { signer: 'unit', aboutItself: false },
  // The old cohort key signs, about the new one (ADR-24 §2 as amended 2026-11-11).
  rotated: { signer: 'unit', aboutItself: false },
  witnessed: { signer: 'unit', aboutItself: false },
  same_as: { signer: 'unit', aboutItself: true },
};
