/**
 * Interest sets (ADR-0010, amendment of 2026-12-17): which shared records a party receives.
 *
 * Every party used to receive every shared record. A voter's views read the election, the roll
 * seal, the keys, the witnessed times, the blocks and the seals, and its own registration; they
 * never read another voter's paperwork, which was most of what every store held (84% of a voter's
 * store at 64 voters). A party now receives what its views read, plus the ancestors its door needs
 * to check those records, and validation is unchanged: a record that arrives still passes the door.
 *
 * - **Paperwork** is one registrant's chain: the registration request and its decisions, the
 *   device's association request, its steps, challenge and answer, the registrant and its tiers,
 *   the association, and a retraction of any of these. Every paperwork record leads back, by its
 *   references, to the request it is about, and that request's author owns it.
 * - **Officers and auditors** (a party declared `full`) receive everything.
 * - **A voter** receives everything but paperwork, its own paperwork, and the paperwork of a
 *   registrant whose device signed a block or a consent it receives: the door checks a device's
 *   signature against that registrant's association (`signsFor`), so the chain is an ancestor of the
 *   block. A voter that wants another registrant's paperwork to audit it fetches it and takes it
 *   through the same door.
 * - **Keyholders and TSAs** receive everything but paperwork. None of their views reads it.
 *
 * The receive rule is monotone: whether a party wants a record depends on records only, and only
 * grows as the sender's log does. A party's log is the shared log filtered by its interest, so
 * parties of the same interest converge as before.
 *
 * @module
 */

import { targets, type PenLog, type Rec } from '@cosys/meta';

import {
  ACCESS_EVENT,
  ASSOCIATION,
  ASSOCIATION_DECISION,
  ASSOCIATION_PRIVATE,
  ASSOCIATION_REQUEST,
  ATTESTATION_ANSWER,
  ATTESTATION_CHALLENGE,
  ATTESTATION_VERDICT,
  REGISTRANT,
  REGISTRANT_PRIVATE,
  REGISTRANT_PUBLIC,
  REGISTRANT_SELECTIVE,
  REGISTRATION_DECISION,
  OFFICER,
  REGISTRATION_REQUEST,
  RETRACTION,
  VOTE_BLOCK,
  VOTE_BLOCK_VOTER,
  key,
} from './concepts';
import { isReassociation } from './election/reassociation';

/** The concepts that make up one registrant's paperwork. */
export const PAPERWORK: ReadonlySet<string> = new Set(
  [
    REGISTRATION_REQUEST,
    REGISTRATION_DECISION,
    REGISTRANT,
    REGISTRANT_PUBLIC,
    REGISTRANT_PRIVATE,
    REGISTRANT_SELECTIVE,
    ASSOCIATION_REQUEST,
    ASSOCIATION_DECISION,
    ATTESTATION_CHALLENGE,
    ATTESTATION_ANSWER,
    ATTESTATION_VERDICT,
    ASSOCIATION,
    ASSOCIATION_PRIVATE,
    ACCESS_EVENT,
  ].map(key),
);

/** Who a party is, for what it receives. */
export interface Interested {
  readonly name: string;
  readonly role: 'officer' | 'keyholder' | 'voter' | 'tsa';
  /** An auditor: receives every record whatever its role. */
  readonly full?: boolean;
}

/**
 * The names a paperwork record's owner goes by, or `null` when the record is not paperwork: the
 * author of the request its references lead back to, and the registrant id that request carries.
 * A re-association request is its own root: it names the registrant only once an officer resolves it.
 */
export function ownerOf(r: Rec, log: PenLog): readonly string[] | null {
  if (r.concept === key(RETRACTION)) {
    const t = log.get(targets(r, 'retracts')[0] ?? '');
    return t ? ownerOf(t, log) : null;
  }
  if (!PAPERWORK.has(r.concept)) return null;
  let at: Rec | undefined = r;
  for (let hops = 0; at && hops < 8; hops++) {
    if (at.concept === key(REGISTRATION_REQUEST) || isReassociation(at)) {
      const registrant = (at.body as { registrant?: unknown } | null)?.registrant;
      return typeof registrant === 'string' ? [at.author, registrant] : [at.author];
    }
    const next: string | undefined = at.refs.find((x) => log.has(x.target))?.target;
    at = next === undefined ? undefined : log.get(next);
  }
  // A chain whose root is not held: owned by its author, which a door then checks.
  return [r.author];
}

/**
 * The registrants whose device signed this record for them: the block's first voter when another
 * key wrote it, a consent's voter when a device signed it. Their paperwork is the record's ancestor.
 */
export function signedFor(r: Rec): readonly string[] {
  if (r.concept === key(VOTE_BLOCK)) {
    const first = (r.body as { voters?: readonly string[] }).voters?.[0];
    return first !== undefined && first !== r.author ? [first] : [];
  }
  if (r.concept === key(VOTE_BLOCK_VOTER)) {
    const voter = (r.body as { voter?: string }).voter;
    return voter !== undefined && voter !== r.author ? [voter] : [];
  }
  return [];
}

/**
 * Whether a party receives a record, read against the sender's log. `ancestry` is the registrants
 * whose paperwork this party needs as the ancestors of records it already receives.
 */
export function wants(
  party: Interested,
  r: Rec,
  log: PenLog,
  ancestry: ReadonlySet<string> = new Set(),
): boolean {
  if (party.full || party.role === 'officer') return true;
  const owner = ownerOf(r, log);
  if (owner === null) return true;
  if (party.role !== 'voter') return false;
  return owner.some((o) => o === party.name || ancestry.has(o));
}

/** The paperwork of the registrants a record was signed for: what must reach a party before it. */
export function ancestorsOf(r: Rec, log: PenLog): Rec[] {
  const owners = new Set(signedFor(r));
  if (owners.size === 0) return [];
  return log.records().filter((x) => ownerOf(x, log)?.some((o) => owners.has(o)) ?? false);
}

/** Every registrant some device signed a block or a consent for: whose paperwork is an ancestor. */
export const ancestryOf = (log: PenLog): Set<string> =>
  new Set(log.records().flatMap((r) => signedFor(r)));

/**
 * What each member of a network is owed, as an officer's peer sees it: an officer of an authority
 * in the log receives everything; any other member, voter or keyholder, a voter's interest. The
 * officers, the ancestry and each paperwork record's owner are read once per log, so a round over
 * every member costs one pass over the log and one filter per member.
 */
export function membersOf(log: PenLog): (user: string, records: readonly Rec[]) => Rec[] {
  const officers = new Set(
    log
      .records()
      .filter((r) => r.concept === key(OFFICER))
      .map((r) => (r.body as { user?: unknown }).user),
  );
  const ancestry = ancestryOf(log);
  const owners = new Map<string, readonly string[] | null>();
  const ownersOf = (r: Rec): readonly string[] | null => {
    let o = owners.get(r.id);
    if (o === undefined) owners.set(r.id, (o = ownerOf(r, log)));
    return o;
  };
  return (user, records) =>
    officers.has(user)
      ? [...records]
      : records.filter((r) => {
          const o = ownersOf(r);
          return o === null || o.some((x) => x === user || ancestry.has(x));
        });
}

/** The records of `records` a member receives, in their order. */
export function forMember(user: string, log: PenLog, records: readonly Rec[]): Rec[] {
  return membersOf(log)(user, records);
}
