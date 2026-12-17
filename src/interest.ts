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
 * - **The counted records** (amendment of 2026-12-17, voter blocks): a vote block, a voter's consent
 *   to it, and a TSA's stamp on it go to a voter only when they are its own: a block it is among the
 *   voters of, its consent, the stamps on its block. One block holds up to sixteen votes, so every
 *   voter holding every block grew each voter's store with the electorate (62,500 blocks a voter at
 *   a million voters). A voter's receipt reads its own block; its `results` read recounts, and
 *   fetches the election's counted records from an officer when it does (`countSetOf`), through the
 *   same door. Officers, auditors, keyholders and TSAs receive every block, as before.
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
  DKG_BINDING,
  DKG_COMMITMENT,
  ELECTION,
  ELECTION_WITNESS,
  KEY_RELEASE,
  VOTE_BLOCK,
  VOTE_BLOCK_VOTER,
  WITNESS_STAMP,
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
 * The voters a counted record belongs to, or `null` when it is not one: a block's voters, a
 * consent's voter, and the voters of the block a TSA stamped (none while the block is not held; the
 * door holds a stamp back until its block arrives, so a sender holds the block first).
 */
export function countedFor(r: Rec, log: PenLog): readonly string[] | null {
  if (r.concept === key(VOTE_BLOCK)) {
    const voters = (r.body as { voters?: unknown }).voters;
    return Array.isArray(voters) ? voters.filter((v): v is string => typeof v === 'string') : [];
  }
  if (r.concept === key(VOTE_BLOCK_VOTER)) {
    const voter = (r.body as { voter?: unknown }).voter;
    return typeof voter === 'string' ? [voter] : [];
  }
  if (r.concept === key(WITNESS_STAMP) && (r.body as { event?: unknown }).event === 'block') {
    const block = log.get(String((r.body as { block?: unknown }).block));
    return block && block.concept === key(VOTE_BLOCK) ? (countedFor(block, log) ?? []) : [];
  }
  return null;
}

/**
 * Whether a party receives a record, read against the sender's log. `ancestry` is the registrants
 * whose paperwork this party needs as the ancestors of records it already receives; `names` are the
 * names a voter goes by in blocks (itself, and the registrants its own requests carry).
 */
export function wants(
  party: Interested,
  r: Rec,
  log: PenLog,
  ancestry: ReadonlySet<string> = new Set(),
  names: ReadonlySet<string> = new Set([party.name]),
): boolean {
  if (party.full || party.role === 'officer') return true;
  const counted = countedFor(r, log);
  if (counted !== null) return party.role !== 'voter' || counted.some((v) => names.has(v));
  const owner = ownerOf(r, log);
  if (owner === null) return true;
  if (party.role !== 'voter') return false;
  return owner.some((o) => names.has(o) || ancestry.has(o));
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

/** The records an election worker writes: who writes one keeps or stamps every block. */
const WORKS: ReadonlySet<string> = new Set(
  [DKG_BINDING, DKG_COMMITMENT, KEY_RELEASE, WITNESS_STAMP].map(key),
);

/**
 * The election's workers in a log: the keyholders and TSAs an election names, the TSAs officers
 * declare for it, and whoever wrote a key-ceremony, release or stamp record. A keyholder checks every block before it releases, and a
 * TSA stamps every block, so both receive every counted record. The set only grows with the log.
 */
export function workersOf(log: PenLog): Set<string> {
  const out = new Set<string>();
  for (const r of log.records()) {
    if (WORKS.has(r.concept)) out.add(r.author);
    // An officer declares a TSA for an election: the declaration names it before it stamps.
    if (r.concept === key(ELECTION_WITNESS)) {
      const tsa = (r.body as { tsa?: unknown }).tsa;
      if (typeof tsa === 'string') out.add(tsa);
    }
    if (r.concept === key(ELECTION)) {
      const b = r.body as { keyholders?: unknown; tsas?: unknown };
      for (const u of [b.keyholders, b.tsas])
        if (Array.isArray(u)) for (const x of u) if (typeof x === 'string') out.add(x);
    }
  }
  return out;
}

/**
 * What each member of a network is owed, as an officer's peer sees it: an officer of an authority
 * in the log receives everything; a keyholder or TSA everything but paperwork it is not owed; any
 * other member a voter's interest: its own counted records, and the paperwork of its own requests
 * and of the registrants whose devices signed its blocks. The officers, the workers, each member's
 * names and blocks and each paperwork record's owner are read once per log, so a round over every
 * member costs one pass over the log and one filter per member.
 */
export function membersOf(log: PenLog): (user: string, records: readonly Rec[]) => Rec[] {
  const officers = new Set(
    log
      .records()
      .filter((r) => r.concept === key(OFFICER))
      .map((r) => (r.body as { user?: unknown }).user),
  );
  const workers = workersOf(log);
  const owners = new Map<string, readonly string[] | null>();
  const ownersOf = (r: Rec): readonly string[] | null => {
    let o = owners.get(r.id);
    if (o === undefined) owners.set(r.id, (o = ownerOf(r, log)));
    return o;
  };
  // A request's author goes by the registrant it carries too; a block names voters by either.
  const aliases = new Map<string, Set<string>>();
  const blocksOf = new Map<string, Rec[]>();
  for (const r of log.records()) {
    if (r.concept === key(REGISTRATION_REQUEST) || isReassociation(r)) {
      const registrant = (r.body as { registrant?: unknown } | null)?.registrant;
      if (typeof registrant === 'string') {
        const a = aliases.get(r.author) ?? new Set<string>();
        aliases.set(r.author, a.add(registrant));
      }
    }
    if (r.concept === key(VOTE_BLOCK))
      for (const v of countedFor(r, log) ?? []) {
        const held = blocksOf.get(v);
        if (held) held.push(r);
        else blocksOf.set(v, [r]);
      }
  }
  let everyone: Set<string> | null = null;
  return (user, records) => {
    if (officers.has(user)) return [...records];
    const worker = workers.has(user);
    const names = new Set([user, ...(aliases.get(user) ?? [])]);
    const ancestry = worker
      ? (everyone ??= ancestryOf(log))
      : new Set([...names].flatMap((n) => (blocksOf.get(n) ?? []).flatMap((b) => signedFor(b))));
    return records.filter((r) => {
      const counted = countedFor(r, log);
      if (counted !== null) return worker || counted.some((v) => names.has(v));
      const o = ownersOf(r);
      return o === null || o.some((x) => names.has(x) || ancestry.has(x));
    });
  };
}

/**
 * The records a recount reads beyond a voter's own, for one election: every block, consent and
 * block stamp, each preceded by the paperwork its door checks a device's signature against.
 * `counted` is the counted records alone, which a fetch's count and digest are of.
 */
export function countSetOf(
  log: PenLog,
  electionId: string,
): { readonly counted: Rec[]; readonly records: Rec[] } {
  const counted = log.records().filter((r) => {
    if (countedFor(r, log) === null) return false;
    if (r.concept === key(WITNESS_STAMP)) {
      const block = log.get(String((r.body as { block?: unknown }).block));
      return (block?.body as { election?: unknown } | undefined)?.election === electionId;
    }
    return (r.body as { election?: unknown }).election === electionId;
  });
  const signers = new Set(counted.flatMap((r) => signedFor(r)));
  const ancestors =
    signers.size === 0
      ? []
      : log.records().filter((x) => ownerOf(x, log)?.some((o) => signers.has(o)) ?? false);
  // In log order, so an ancestor reaches the door before what it signed for.
  const wanted = new Set([...counted, ...ancestors].map((r) => r.id));
  return { counted, records: log.records().filter((r) => wanted.has(r.id)) };
}

/** The records of `records` a member receives, in their order. */
export function forMember(user: string, log: PenLog, records: readonly Rec[]): Rec[] {
  return membersOf(log)(user, records);
}
