/**
 * Every record is validated before it enters a store, at every door and from any source (plan 1.3,
 * ADR-0002, laws C5 and H4): the writer runs the same checks as every replica. In order:
 *
 * 1. its concept and roles are declared (the registry, law H3);
 * 2. its author is in the network's directory, its id is the hash of its content, its signature
 *    verifies, and no agent key signed a reserved concept (`src/signing.ts`, plan 1.5);
 * 3. some engine validates its concept;
 * 4. that validator accepts it: exactly the body fields the concept names, an author the election
 *    (or, for a network's founding records, the authority's founder) gives that part, the entity
 *    and the relations the engine writes.
 *
 * A record fails one of these and is refused, or waits: one that names an election the store does
 * not hold yet is pending until it does. A concept no engine validates yet is refused, so nothing
 * enters a view unchecked. A peer on no network (a daemon before plan 2.1) has no directory, and
 * refuses every record that gets past the registry.
 *
 * @module
 */

import { targets, type PenLog, type Rec, type Registry } from '@cosys/meta';

import {
  ADMIN,
  ADMIN_CANCELLATION,
  ADMIN_PROPOSAL,
  ANCHOR,
  ATTESTATION_POLICY,
  AUTHORITY,
  AUTHORITY_PEER,
  BALLOT_PROPOSAL,
  CERTIFICATION,
  CERTIFICATION_PROPOSAL,
  COSIGN,
  DKG_ACK,
  DKG_COMMIT,
  DKG_COMMITMENT,
  DKG_RESULT,
  DISCLOSURE_POLICY,
  DKG_COMPLAINT,
  DKG_SHARE,
  ELECTION,
  ELECTION_KEY,
  ELECTION_PROPOSAL,
  INTAKE_POLICY,
  INVITATION,
  INVITATION_ANSWER,
  INVITATION_CANCELLATION,
  KEY_RELEASE,
  NETWORK,
  OFFICER,
  PAIRING_REVOCATION,
  POLLING_DEVICE,
  REGISTRATION_DECISION,
  REGISTRANT,
  REGISTRANT_PUBLIC,
  REGISTRATION_FIELD,
  REGISTRATION_REQUEST,
  ASSOCIATION,
  ASSOCIATION_DECISION,
  ASSOCIATION_REQUEST,
  ATTESTATION_ANSWER,
  ATTESTATION_CHALLENGE,
  RESULT_SEAL,
  RETRACTION,
  ROLL_FINAL,
  SIGNING_SESSION,
  USER,
  USER_ENCRYPTION_KEY,
  USER_KEY,
  VOTE_BLOCK,
  VOTE_BLOCK_VOTER,
  WITNESS_STAMP,
  ELECTION_WITNESS,
  key,
} from './concepts';
import { deviceEntity, peerEntity } from './governance/authority-config';
import { NONCE } from './governance/pairing';
import { STATEMENT_MAX, type CosignBody, type ProposalBody } from './election/certify';
import type { AnchorBody, BlockBody, ResultBody } from './election/count';
import { blockVoterEntity, type BlockVoterBody } from './election/pool';
import { ballotEntity, ballotRefusal, type BallotProposalBody } from './election/ballots';
import { electionIn, electionRefusal, type ElectionBody } from './election/election';
import {
  ENCRYPTION_KEY_ALG,
  REASSOCIATION_MODES,
  encryptionKeyEntity,
  intakePolicyEntity,
  validBridgeUrl,
  type EncryptionKeyBody,
  type IntakePolicyBody,
} from './election/intake';
import {
  AUDIENCES,
  RETRACTABLE,
  attestationEntity,
  disclosureEntity,
  retractionEntity,
  type AttestationBody,
  type DisclosureBody,
} from './election/policy';
import {
  FIELD_NAME,
  REQUIREMENTS,
  TIERS,
  fieldEntity,
  managersOf,
  proposalEntity,
  proposalRefusal,
  type ElectionProposalBody,
  type FieldBody,
} from './election/setup';
import {
  DKG_MAX_ATTEMPTS,
  revealDigest,
  type CommitBody,
  type CommitmentBody,
  type ComplaintBody,
  type KeyBody,
  type ReleaseBody,
  type ShareBody,
} from './election/keys';
import { canonicalJson } from './records';
import type { DecisionBody, RequestBody, RollBody } from './election/registration';
import {
  CHECKLIST_ITEMS,
  UUID,
  answerEntity,
  associationEntity,
  challengeEntity,
  checklistGateMet,
  decisionEntity,
  isCeremonyRequest,
  requestEntity,
  type AnswerBody,
  type AssociationDecisionBody,
  type AssociationRequestBody,
  type CeremonyDecisionBody,
  type CeremonyRequestBody,
  type ChallengeBody,
  type Envelope,
} from './election/ceremony';
import {
  REGISTRANT_STATUSES,
  associationRecordEntity,
  everDeviceOf,
  publicEntity,
  registrantEntity,
  tierDigest,
  type AssociationBody,
  type RegistrantBody,
  type RegistrantPublicBody,
} from './election/registrant';
import {
  NOT_APPROVED,
  REASSOCIATION_FIELDS,
  isReassociation,
  reassociationEntity,
  type ReassociationBody,
  type ReassociationStepBody,
} from './election/reassociation';
import type { StampBody } from './election/witness';
import {
  ADMIN_CHANGE_DELAY_MS,
  RAD,
  currentAdmin,
  officersOf,
  quorumOf,
  sealed,
  signersOf,
  sortRoster,
  thresholdOf,
  toSecond,
} from './governance/admin';
import { ALL_SCOPES, MEMBER_KEY, userIdOf } from './governance/found';
import {
  AUTHORITY_INVITE,
  INVITATION_SPAN_MS,
  OFFICER_INVITE,
  chainOf,
  inviteeOf,
} from './governance/invite';
import { KEYHOLDER_INVITE, presetExpiry, seatEntity } from './election/keyholders';
import { canonicalOf } from './conversion/network';
import { signatureRefusal, type Directory } from './signing';
import { naming } from './grown';

/** Why a peer on no network refuses every declared record. */
export const NO_NETWORK = 'this peer is on no network yet';

export type Verdict =
  | 'valid'
  | {
      readonly pending: string;
      /** The one record it waits for, when that is all: checking it before then changes nothing. */
      readonly awaits?: string;
    }
  | { readonly refused: string };

export interface Doorway {
  /** The concepts this holder admits. */
  readonly concepts: Registry;
  /** Who holds which key on this holder's network; `null` for a peer on no network yet. */
  readonly directory: Directory | null;
  /**
   * The shortest wait before an administration change takes effect that this holder admits (law
   * D4): 300 s, unless the holder runs for a test party, where upstream lets a run shorten it.
   */
  readonly adminDelayMs?: number;
  /**
   * Whether a record by an author this holder does not know yet waits for the author's key rather
   * than being refused. A peer replicated to by several others can take a record before the one
   * that names its author (an acceptance before its invitation, from two senders); refused, it was
   * set aside for good (2026-12-18, four officers). It is still checked in full once the key is held.
   */
  readonly awaitAuthors?: boolean;
}

type Validator = (r: Rec, held: PenLog, at: Doorway) => Verdict;

const refused = (why: string): Verdict => ({ refused: why });
/** Waits for a record, by its id. */
const awaits = (id: string): Verdict => ({ pending: `${id} is not held yet`, awaits: id });
const ok = (cond: boolean, why: string): Verdict => (cond ? 'valid' : refused(why));
const all = (...checks: (() => Verdict)[]): Verdict => {
  for (const c of checks) {
    const v = c();
    if (v !== 'valid') return v;
  }
  return 'valid';
};
const obj = (x: unknown): x is Readonly<Record<string, unknown>> =>
  typeof x === 'object' && x !== null && !Array.isArray(x);
const strings = (x: unknown): x is readonly string[] =>
  Array.isArray(x) && x.every((s) => typeof s === 'string');
const text = (x: unknown): x is string => typeof x === 'string' && x !== '';
/** Whether a body has exactly these fields, so a record carries nothing its concept does not name. */
const fields = (b: unknown, names: readonly string[]): boolean =>
  obj(b) && JSON.stringify(Object.keys(b).sort()) === JSON.stringify([...names].sort());
const sorted = (xs: readonly string[]): boolean => xs.every((x, i) => i === 0 || xs[i - 1]! <= x);
const ascending = (xs: readonly string[]): boolean => xs.every((x, i) => i === 0 || xs[i - 1]! < x);
const HASH = /^[0-9a-f]{64}$/;
/** Upstream's `add-authority-peer` peer id. */
const PEER_ID = /^[A-Za-z0-9]{16,128}$/;
const json = (x: unknown): string => JSON.stringify(x);
const only = (r: Rec, role: string, target: string): boolean =>
  json(r.refs) === json([{ role, target }]);

/** The election a record names, if the store holds it. */
function election(
  held: PenLog,
  id: unknown,
  then: (e: ElectionBody, id: string) => Verdict,
): Verdict {
  if (typeof id !== 'string') return refused('it names no election');
  const e = electionIn(held, id);
  return e ? then(e, id) : { pending: `election ${id} is not held yet` };
}

/** The one record a role names, if the store holds it. */
function named(r: Rec, role: string, held: PenLog, then: (t: Rec) => Verdict): Verdict {
  const ts = targets(r, role);
  if (ts.length !== 1) return refused(`it names one record by ${role}`);
  const t = held.get(ts[0]!);
  return t ? then(t) : awaits(ts[0]!);
}

/**
 * Whether `author` is `voter`, or a user an association of it names by its device key: one held now
 * or removed since. A removal is not read here, because a record signed before it may arrive after it,
 * and two peers that took the two in different orders would then hold different votes. Which signed
 * votes count is decided over the whole log, by when the block was witnessed (`election/countable.ts`;
 * ADR-0005, amendment of 2026-12-28). An association not held yet may still arrive, so its record waits.
 */
const signsFor = (held: PenLog, author: string, voter: string): Verdict =>
  author === voter || everDeviceOf(held, voter, author)
    ? 'valid'
    : { pending: `no association of ${voter} with the device ${author} is held yet` };

const officer = (e: ElectionBody, r: Rec): Verdict =>
  ok(e.officers.includes(r.author), `${r.author} is not an officer of this election`);
const keyholder = (e: ElectionBody, r: Rec): Verdict =>
  ok(e.keyholders.includes(r.author), `${r.author} is not a keyholder of this election`);

/** A body with exactly these fields, checked before anything reads it. */
const shaped = (r: Rec, names: readonly string[], then: () => Verdict): Verdict =>
  fields(r.body, names) ? then() : refused(`its body has exactly: ${names.join(', ')}`);

const PROPOSAL_FIELDS = [
  'authority',
  'election',
  'title',
  'type',
  'date',
  'revisionDeadline',
  'ballotDeadline',
  'keyholders',
  'threshold',
  'tags',
  'instructions',
  'timeline',
];

const ELECTION_FIELDS = [
  'title',
  'officers',
  'officerNeed',
  'tsas',
  'tsaNeed',
  'keyholders',
  'keyholderNeed',
  'ballots',
  'registrationEnds',
  'draftsClose',
  'castingOpens',
  'castingCloses',
];

/** The DKG attempt a key-ceremony record belongs to, as its entity names it. */
const attemptOf = (r: Rec): string => String((r.body as { attempt?: unknown } | null)?.attempt);
const attemptValid = (r: Rec): Verdict => {
  const n = (r.body as { attempt?: unknown }).attempt;
  return ok(
    Number.isSafeInteger(n) && (n as number) >= 1 && (n as number) <= DKG_MAX_ATTEMPTS,
    `its attempt is 1 to ${DKG_MAX_ATTEMPTS}`,
  );
};

/** A record of the key ceremony: by a keyholder of its election, with this entity and no relation. */
const ceremony = (
  r: Rec,
  held: PenLog,
  names: readonly string[],
  entity: (id: string) => string,
  more: (e: ElectionBody) => Verdict = () => 'valid',
): Verdict =>
  shaped(r, names, () =>
    election(held, (r.body as { election?: unknown }).election, (e, id) =>
      all(
        () => keyholder(e, r),
        () => ok(r.entity === entity(id), `its entity is ${entity('<election>')}`),
        () => more(e),
      ),
    ),
  );

type Body = Readonly<Record<string, unknown>>;
const int = (x: unknown): x is number => Number.isSafeInteger(x);
const bodyOf = (r: Rec): Body => r.body as Body;

/** The founding records of a network: by the author of the authority they belong to. */
const byFounder = (r: Rec, authority: Rec): Verdict =>
  ok(r.author === authority.author, 'it is written by the officer who founded its authority');

/** The record a role names, of a concept, with these body fields. */
const namedOf = (
  r: Rec,
  held: PenLog,
  concept: string,
  match: Body,
  then: (t: Rec) => Verdict,
): Verdict =>
  named(r, 'of', held, (t) =>
    t.concept === concept && Object.entries(match).every(([k, v]) => bodyOf(t)[k] === v)
      ? then(t)
      : refused(`it is of a ${concept} record that matches it`),
  );

const SCOPES: ReadonlySet<string> = new Set(ALL_SCOPES);
/** Upstream's `PERSON_TEXT_RE`: a name or title an invitation offers. */
const PERSON_TEXT = /^[\p{L}\p{N} .,'()&-]{1,80}$/u;
const NETWORK_FIELDS = [
  ['id', 'authority', 'name', 'relays', 'tsas', 'tsaNeed', 'electionType'],
  ['id', 'authority', 'name', 'image', 'relays', 'tsas', 'tsaNeed', 'electionType'],
];
/** A network's TSAs: upstream's `{ url }` entries. */
const tsaList = (x: unknown): boolean =>
  Array.isArray(x) && x.every((t) => fields(t, ['url']) && typeof (t as Body).url === 'string');
const imageRef = (x: unknown): boolean =>
  fields(x, ['url']) && typeof (x as Body).url === 'string' && (x as Body).url !== '';
/** Upstream's keyholder seat name (`invite-keyholder` `NAME_RE`). */
const SEAT_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/;

/** Thresholds as upstream's `ThresholdPoliciesValid`: each names a scope and needs one signature or more. */
const policiesValid = (policies: unknown): boolean =>
  Array.isArray(policies) &&
  policies.every(
    (p: unknown) =>
      fields(p, ['policy', 'threshold']) &&
      SCOPES.has(String((p as Body).policy)) &&
      int((p as Body).threshold) &&
      ((p as Body).threshold as number) >= 1,
  );

const scopesValid = (x: unknown): x is readonly string[] =>
  strings(x) && x.every((s) => SCOPES.has(s)) && new Set(x).size === x.length;

/** A proposed roster: each officer once, with a name, a title and sorted scopes, in roster order. */
function rosterValid(roster: unknown): boolean {
  if (!Array.isArray(roster)) return false;
  const shaped = roster.every((e: unknown) => {
    if (!fields(e, ['proposedName', 'user', 'title', 'scopes'])) return false;
    const o = e as Body;
    return (
      text(o.proposedName) &&
      text(o.user) &&
      text(o.title) &&
      scopesValid(o.scopes) &&
      sorted(o.scopes)
    );
  });
  if (!shaped) return false;
  const entries = roster as { user: string }[];
  return (
    new Set(entries.map((e) => e.user)).size === entries.length &&
    json(sortRoster(roster as never)) === json(roster)
  );
}

/** The officer records of a generation: reading every record held for each check cost a joiner more, the
 * more officers the network had (2026-12-30). */
const officersNaming = naming(key(OFFICER), 'of');

/** A generation with all its officers held. */
interface Generation {
  readonly admin: Rec;
  readonly officers: readonly Rec[];
}

/**
 * A generation once all its officers are held: the founding one has its founder, and a later one
 * every officer its proposal lists. Until then a record that acts under it waits, so the order in
 * which a replica receives a generation's records never decides what it admits (C5).
 */
function whole(held: PenLog, admin: Rec, then: (g: Generation) => Verdict): Verdict {
  const officers = officersOf(officersNaming(held, admin.id), admin);
  const proposal = targets(admin, 'enacts')[0];
  const roster = proposal === undefined ? undefined : held.get(proposal);
  const need = roster === undefined ? 1 : (bodyOf(roster).officers as unknown[]).length;
  return officers.length < need
    ? { pending: `the officers of administration ${admin.id} are not all held yet` }
    : then({ admin, officers });
}

/**
 * The generation of `authority` current at `at`, among those held. A later one this replica has
 * not received yet cannot change the answer for long: every change is proposed the full delay
 * before it takes effect, which is the row that orders it (ADR-0007, amendment of 2026-12-11).
 */
function currentAt(
  held: PenLog,
  authority: unknown,
  at: number,
  then: (g: Generation) => Verdict,
): Verdict {
  const current = currentAdmin(
    [...held.ofConcept(key(ADMIN)), ...held.ofConcept(key(ADMIN_CANCELLATION))],
    String(authority),
    at,
  );
  return current
    ? whole(held, current, then)
    : { pending: `no administration of ${String(authority)} is held yet` };
}

/** The generation of `authority` that takes effect at `effectiveAt`, once held. */
function generationOf(
  held: PenLog,
  authority: unknown,
  effectiveAt: unknown,
  then: (g: Generation) => Verdict,
): Verdict {
  const admin = held
    .ofConcept(key(ADMIN))
    .find((a) => bodyOf(a).authority === authority && bodyOf(a).effectiveAt === effectiveAt);
  return admin
    ? whole(held, admin, then)
    : { pending: `the administration of ${String(effectiveAt)} is not held yet` };
}

/**
 * A ballot's confirmation session (plan 2.2, `task-sign`): opened at `ceb` on a ballot proposal, by
 * a `ceb` officer of the authority's administration current when it opens.
 */
function ballotSession(r: Rec, ballot: Rec, held: PenLog, b: Body): Verdict {
  return named(ballot, 'of', held, (e) =>
    all(
      () => ok(e.concept === key(ELECTION_PROPOSAL), 'its ballot is of an election proposal'),
      () =>
        ok(
          (e.body as ElectionProposalBody).authority === b.authority && b.scope === 'ceb',
          "it signs its authority's ballot at ceb",
        ),
      () => ok(r.entity === `${ballot.entity}/signing/ceb`, 'its entity'),
      () =>
        currentAt(held, b.authority, r.stamp, (g) =>
          ok(
            bodyOf(g.admin).effectiveAt === b.admin && holdersIn(g, 'ceb').includes(r.author),
            'it is opened by a ceb officer of the administration current when it opens',
          ),
        ),
    ),
  );
}

const usersOf = (g: Generation): string[] => g.officers.map((o) => String(bodyOf(o).user));
const holdersIn = (g: Generation, scope: string): string[] =>
  g.officers
    .filter((o) => (bodyOf(o).scopes as string[]).includes(scope))
    .map((o) => String(bodyOf(o).user));

/** A later administration: the generation a proposal names, sealed by the `rad` quorum (D2, E6). */
const promotion = (r: Rec, held: PenLog, b: Body): Verdict =>
  all(
    () => ok(r.refs.length === 3, 'it names its authority, its proposal and its session'),
    () => namedOf(r, held, key(AUTHORITY), { id: b.authority }, () => 'valid'),
    () =>
      named(r, 'enacts', held, (p) =>
        all(
          () => ok(p.concept === key(ADMIN_PROPOSAL), 'it enacts an administration proposal'),
          () =>
            ok(
              bodyOf(p).authority === b.authority &&
                bodyOf(p).effectiveAt === b.effectiveAt &&
                json(bodyOf(p).thresholds) === json(b.thresholds),
              'it is the generation its proposal names',
            ),
          () =>
            named(r, 'answers', held, (s) => {
              if (
                s.concept !== key(SIGNING_SESSION) ||
                bodyOf(s).scope !== RAD ||
                targets(s, 'subject')[0] !== p.id
              )
                return refused('it answers the rad signing session on its proposal');
              // The quorum is the one of the generation the session opened under (D2).
              return generationOf(held, b.authority, bodyOf(s).admin, (g) => {
                const holders = holdersIn(g, RAD);
                const need = thresholdOf(g.admin, RAD);
                const signers = signersOf(held.records(), s);
                if (!sealed(holders, need, signers))
                  return {
                    pending: `its session holds ${quorumOf(holders, signers)} of the ${need} rad signatures it needs`,
                  };
                return ok(
                  holders.includes(r.author) && signers.includes(r.author),
                  'it is written by a rad officer who signed it',
                );
              });
            }),
        ),
      ),
  );
/** Whether `r`'s author manages the elections of the authority whose proposal `of` names. */
function manages(r: Rec, held: PenLog, of: Rec): Verdict {
  const p = held.get(targets(of, 'of')[0] ?? '');
  const authority = (p?.body as ElectionProposalBody | undefined)?.authority;
  const m = authority === undefined ? null : managersOf(held, authority, r.stamp);
  return m && m.officers.includes(r.author)
    ? 'valid'
    : { pending: `${r.author} is not held as a manager of ${String(authority)}'s elections` };
}

/**
 * A record of an election proposal's registration policy: of that proposal, naming its election,
 * by one of the officers who may write it. An officer's record may arrive after it, so that waits.
 */
const ofProposal = (r: Rec, held: PenLog, then: (p: Rec) => Verdict): Verdict =>
  named(r, 'of', held, (p) => {
    if (p.concept !== key(ELECTION_PROPOSAL)) return refused('it is of an election proposal');
    const e = p.body as ElectionProposalBody;
    return all(
      () =>
        ok(
          (r.body as { election?: unknown }).election === e.election,
          "it names its proposal's election",
        ),
      () => then(p),
      () => manages(r, held, r),
    );
  });

/**
 * An invitation to another authority, as `invite-authority` writes it: by an officer of the current
 * administration. Upstream saves it under an `iad` signing session, but that session's row checks
 * only that its author is an officer, not that they hold `iad`. It is never resent.
 */
const authorityInvitation = (r: Rec, held: PenLog): Verdict =>
  shaped(r, ['authority', 'type', 'name', 'expiration', 'inviteKey'], () => {
    const b = bodyOf(r);
    return all(
      () => ok(text(b.authority) && b.type === AUTHORITY_INVITE, 'it is an authority invitation'),
      () => ok(typeof b.name === 'string' && PERSON_TEXT.test(b.name), 'it offers a name'),
      () =>
        ok(typeof b.inviteKey === 'string' && HASH.test(b.inviteKey), 'its key is 32 bytes of hex'),
      () =>
        ok(
          int(b.expiration) && b.expiration === r.stamp + INVITATION_SPAN_MS,
          'it expires an hour after it is made',
        ),
      () =>
        ok(
          r.entity === `authority/${String(b.authority)}/invitation/${String(b.inviteKey)}`,
          'its entity',
        ),
      () => ok(r.refs.length === 1, 'it names its authority alone'),
      () => namedOf(r, held, key(AUTHORITY), { id: b.authority }, () => 'valid'),
      () =>
        currentAt(held, b.authority, r.stamp, (g) =>
          ok(
            usersOf(g).includes(r.author),
            'it is sent by an officer of the current administration',
          ),
        ),
    );
  });

/** Whether `user` accepted an officer invitation of `authority` before `at` (law D1). */
const acceptedBefore = (held: PenLog, authority: unknown, user: string, at: number): boolean =>
  held.records().some((a) => {
    if (a.concept !== key(INVITATION_ANSWER) || a.stamp >= at) return false;
    const ab = bodyOf(a);
    if (ab.accepted !== true || ab.user !== user) return false;
    const inv = held.get(targets(a, 'answers')[0] ?? '');
    return inv !== undefined && bodyOf(inv).authority === authority;
  });

/**
 * Who may resend or withdraw an invitation: the officer who sent it, or a `rad` officer of the
 * administration current then (upstream's `invite-not-authorized`).
 */
const senderOrRad = (r: Rec, held: PenLog, version: Rec, authority: unknown): Verdict => {
  const original = chainOf(held.records(), version)?.versions[0];
  if (original?.author === r.author) return 'valid';
  return currentAt(held, authority, r.stamp, (g) =>
    ok(
      holdersIn(g, RAD).includes(r.author),
      'it is written by the officer who sent the invitation or a rad officer',
    ),
  );
};

/**
 * An entry of an authority's configuration (`src/governance/authority-config.ts`): of the authority
 * it names, by an officer of the administration current when it is made. Upstream writes it under a
 * `cap` or `vrg` signing session, whose row checks only that its author is an officer.
 */
const configEntry =
  (fields: readonly string[], entity: (b: Body) => string, shape: (b: Body) => boolean) =>
  (r: Rec, held: PenLog): Verdict =>
    shaped(r, fields, () => {
      const b = bodyOf(r);
      return all(
        () => ok(text(b.authority) && shape(b), 'its fields are named'),
        () => ok(r.entity === entity(b), 'its entity'),
        () => ok(r.refs.length === 1, 'it names its authority alone'),
        () => namedOf(r, held, key(AUTHORITY), { id: b.authority }, () => 'valid'),
        () =>
          currentAt(held, b.authority, r.stamp, (g) =>
            ok(usersOf(g).includes(r.author), 'it is written by an officer'),
          ),
      );
    });

/** A key revoked: by the user whose key it is. */
const keyRevocation = (r: Rec, t: Rec): Verdict =>
  all(
    () => ok(r.entity === `${t.entity}/retraction`, "a retraction's entity"),
    () => ok(r.stamp >= t.stamp, 'it revokes a key added before it'),
    () => ok(r.author === bodyOf(t).user, 'a user revokes its own key'),
  );

/** The removal of a configuration entry: by an officer, as upstream's signing session checks. */
const configRetraction = (r: Rec, t: Rec, held: PenLog): Verdict => {
  const b = bodyOf(t);
  return all(
    () => ok(r.entity === `${t.entity}/retraction`, "a retraction's entity"),
    () => ok(r.stamp >= t.stamp, 'it removes an entry made before it'),
    () =>
      currentAt(held, b.authority, r.stamp, (g) =>
        ok(usersOf(g).includes(r.author), 'it is written by an officer'),
      ),
  );
};

const GOVERNANCE: Readonly<Record<string, Validator>> = {
  [key(AUTHORITY_PEER)]: configEntry(
    ['authority', 'peerId'],
    (b) => peerEntity(String(b.authority), String(b.peerId)),
    (b) => typeof b.peerId === 'string' && PEER_ID.test(b.peerId),
  ),
  [key(POLLING_DEVICE)]: configEntry(
    ['authority', 'deviceHash', 'label'],
    (b) => deviceEntity(String(b.authority), String(b.deviceHash)),
    (b) =>
      typeof b.deviceHash === 'string' &&
      HASH.test(b.deviceHash) &&
      typeof b.label === 'string' &&
      b.label === b.label.trim(),
  ),
  // A user writes its own record; a revision supersedes the last one, under a new name.
  [key(USER)]: (r, held) =>
    shaped(r, ['id', 'name', 'network'], () => {
      const b = bodyOf(r);
      const revised = targets(r, 'supersedes').length > 0;
      return all(
        () => ok(text(b.id) && text(b.name) && text(b.network), 'its fields are named'),
        () => ok(r.author === b.id, 'a user writes its own record'),
        () => ok(r.entity === `network/${String(b.network)}/user/${String(b.id)}`, 'its entity'),
        () => ok(r.refs.length === (revised ? 1 : 0), 'a user names only what it revises'),
        () =>
          revised
            ? all(
                () =>
                  ok(
                    typeof b.name === 'string' && PERSON_TEXT.test(b.name),
                    'a revised name is a name',
                  ),
                () =>
                  named(r, 'supersedes', held, (prev) =>
                    all(
                      () =>
                        ok(
                          prev.concept === r.concept && prev.entity === r.entity,
                          'it revises its own user record',
                        ),
                      () => ok(prev.stamp < r.stamp, 'it is made after what it revises'),
                    ),
                  ),
              )
            : 'valid',
      );
    }),

  [key(USER_KEY)]: (r, held) =>
    shaped(r, ['user', 'network', 'type', 'key', 'expiration'], () => {
      const b = bodyOf(r);
      return all(
        () => ok(text(b.user) && text(b.network), 'its user and network are named'),
        () => ok(r.author === b.user, 'a user declares its own key'),
        () => ok(b.type === MEMBER_KEY, `its type is ${MEMBER_KEY}`),
        () => ok(typeof b.key === 'string' && HASH.test(b.key), 'its key is 32 bytes of hex'),
        () => ok(int(b.expiration) && b.expiration > r.stamp, 'it expires after it is written'),
        () =>
          ok(
            r.entity === `network/${String(b.network)}/user/${String(b.user)}/key/${String(b.key)}`,
            'its entity',
          ),
        () => namedOf(r, held, key(USER), { id: b.user, network: b.network }, () => 'valid'),
      );
    }),

  // An officer revokes one dashboard pairing, as upstream's `DashboardPairingRevocation` row: by a
  // user who holds a key in the network, once per pairing (its primary key is the user and nonce).
  [key(PAIRING_REVOCATION)]: (r, held) =>
    shaped(r, ['user', 'nonce', 'network'], () => {
      const b = bodyOf(r);
      return all(
        () => ok(text(b.user) && text(b.network), 'its user and network are named'),
        () => ok(typeof b.nonce === 'string' && NONCE.test(b.nonce), 'its nonce'),
        () => ok(r.author === b.user, 'an officer revokes their own pairing'),
        () => ok(r.entity === `user/${String(b.user)}/pairing/${String(b.nonce)}`, 'its entity'),
        () => ok(r.refs.length === 0, 'it names no record'),
        () =>
          ok(
            !held
              .ofConcept(key(PAIRING_REVOCATION))
              .some((o) => o.entity === r.entity && o.id !== r.id),
            'a pairing is revoked once',
          ),
        () =>
          held
            .ofConcept(key(USER_KEY))
            .some((k) => bodyOf(k).user === b.user && bodyOf(k).network === b.network)
            ? 'valid'
            : { pending: `no key of ${String(b.user)} in the network is held yet` },
      );
    }),

  // Any party may found an authority; what it governs comes with its administration.
  [key(AUTHORITY)]: (r) =>
    shaped(r, ['id', 'name', 'domain'], () => {
      const b = bodyOf(r);
      return all(
        () => ok(text(b.id) && text(b.name) && text(b.domain), 'its fields are named'),
        () => ok(r.entity === `authority/${String(b.id)}`, 'its entity'),
        () => ok(r.refs.length === 0, 'an authority names no record'),
      );
    }),

  [key(ADMIN)]: (r, held) =>
    shaped(r, ['authority', 'effectiveAt', 'thresholds'], () => {
      const b = bodyOf(r);
      const policies = b.thresholds;
      return all(
        () => ok(text(b.authority) && int(b.effectiveAt), 'its authority and time are named'),
        () =>
          ok(
            policiesValid(policies),
            'each threshold names a scope and needs one signature or more',
          ),
        () =>
          ok(
            r.entity ===
              `authority/${String(b.authority)}/admin/${canonicalOf(b.effectiveAt as number)}`,
            'its entity',
          ),
        () =>
          targets(r, 'enacts').length > 0
            ? promotion(r, held, b)
            : all(
                () =>
                  ok(r.refs.length === 1, 'a founding administration names its authority alone'),
                () =>
                  namedOf(r, held, key(AUTHORITY), { id: b.authority }, (a) =>
                    all(
                      () => byFounder(r, a),
                      // A later administration comes by proposal and signatures.
                      () =>
                        ok(
                          !held
                            .records()
                            .some(
                              (x) =>
                                x.concept === r.concept &&
                                x.id !== r.id &&
                                bodyOf(x).authority === b.authority &&
                                targets(x, 'enacts').length === 0,
                            ),
                          'an authority has one founding administration',
                        ),
                    ),
                  ),
              ),
      );
    }),

  [key(OFFICER)]: (r, held) =>
    shaped(r, ['authority', 'admin', 'user', 'title', 'scopes'], () => {
      const b = bodyOf(r);
      return all(
        () =>
          ok(
            text(b.authority) && int(b.admin) && text(b.user) && text(b.title),
            'its fields are named',
          ),
        () =>
          ok(
            strings(b.scopes) &&
              b.scopes.every((x) => SCOPES.has(x)) &&
              new Set(b.scopes).size === b.scopes.length,
            'its scopes are scopes, each once',
          ),
        () =>
          ok(
            r.entity ===
              `authority/${String(b.authority)}/admin/${canonicalOf(b.admin as number)}/officer/${String(b.user)}`,
            'its entity',
          ),
        () =>
          namedOf(r, held, key(ADMIN), { authority: b.authority, effectiveAt: b.admin }, (a) =>
            all(
              () => ok(r.author === a.author, "it is written by its administration's author"),
              () => {
                const enacted = targets(a, 'enacts')[0];
                if (enacted === undefined) return 'valid';
                const p = held.get(enacted);
                const entries = (p ? (bodyOf(p).officers as Body[]) : []) ?? [];
                return ok(
                  entries.some(
                    (e) =>
                      e.user === b.user && e.title === b.title && json(e.scopes) === json(b.scopes),
                  ),
                  'it is an officer its proposal names',
                );
              },
            ),
          ),
      );
    }),

  [key(ADMIN_PROPOSAL)]: (r, held, at) =>
    shaped(r, ['authority', 'effectiveAt', 'thresholds', 'officers'], () => {
      const b = bodyOf(r);
      const roster = b.officers as { user: string; scopes: string[] }[];
      const radHolders = (): number => roster.filter((e) => e.scopes.includes(RAD)).length;
      const radNeed = (): number => {
        const p = (b.thresholds as { policy: string; threshold: number }[]).find(
          (x) => x.policy === RAD,
        );
        return p?.threshold ?? 1;
      };
      return all(
        () =>
          ok(
            text(b.authority) && int(b.effectiveAt) && b.effectiveAt % 1000 === 0,
            'its authority and its time, to the second, are named',
          ),
        () =>
          ok(
            policiesValid(b.thresholds),
            'each threshold names a scope and needs one signature or more',
          ),
        () => ok(rosterValid(roster), 'each officer is named once, in roster order'),
        () =>
          ok(
            radHolders() > 0 && radNeed() <= radHolders(),
            'someone it names can still change the administration',
          ),
        () =>
          ok(
            (b.effectiveAt as number) >=
              toSecond(r.stamp) + (at.adminDelayMs ?? ADMIN_CHANGE_DELAY_MS),
            'it takes effect no sooner than the delay after it is made',
          ),
        () =>
          ok(
            r.entity ===
              `authority/${String(b.authority)}/admin-proposal/${canonicalOf(b.effectiveAt as number)}`,
            'its entity',
          ),
        () => ok(r.refs.length === 1, 'it names its authority alone'),
        () =>
          namedOf(r, held, key(AUTHORITY), { id: b.authority }, () =>
            currentAt(held, b.authority, r.stamp, (g) =>
              ok(
                usersOf(g).includes(r.author),
                'it is proposed by an officer of the current administration',
              ),
            ),
          ),
        () => {
          const users = new Set(held.ofConcept(key(USER)).map((u) => bodyOf(u).id));
          const missing = roster.find((e) => !users.has(e.user));
          return missing ? { pending: `user ${missing.user} is not held yet` } : 'valid';
        },
        // An officer the change adds accepted an invitation first (D1).
        () =>
          currentAt(held, b.authority, r.stamp, (g) => {
            const now = new Set(usersOf(g));
            const unpaired = roster.find(
              (e) => !now.has(e.user) && !acceptedBefore(held, b.authority, e.user, r.stamp),
            );
            return unpaired
              ? { pending: `no acceptance by ${unpaired.user} of an invitation is held yet` }
              : 'valid';
          }),
      );
    }),

  [key(INVITATION)]: (r, held) =>
    bodyOf(r).type === KEYHOLDER_INVITE
      ? seatInvitation(r, held)
      : bodyOf(r).type === AUTHORITY_INVITE
        ? authorityInvitation(r, held)
        : officerInvitation(r, held),

  [key(INVITATION_ANSWER)]: (r, held) => {
    const accepted = bodyOf(r).accepted === true;
    return shaped(
      r,
      accepted && bodyOf(r).user !== undefined
        ? ['authority', 'accepted', 'user']
        : ['authority', 'accepted'],
      () => {
        const b = bodyOf(r);
        return all(
          () => ok(text(b.authority) && typeof b.accepted === 'boolean', 'its fields are named'),
          () =>
            ok(
              !accepted || text(b.user) || b.user === undefined,
              'an acceptance names its user, if any',
            ),
          () => ok(r.refs.length === 1, 'it names what it answers alone'),
          () =>
            named(r, 'answers', held, (inv) =>
              all(
                () =>
                  ok(
                    inv.concept === key(INVITATION) && bodyOf(inv).authority === b.authority,
                    'it answers an invitation of its authority',
                  ),
                () =>
                  ok(
                    r.author === inviteeOf(String(bodyOf(inv).inviteKey)),
                    'it is written by the holder of the invitation key',
                  ),
                () => ok(r.entity === `${inv.entity}/answer`, 'its entity'),
                () =>
                  ok(
                    !accepted || (bodyOf(inv).type === AUTHORITY_INVITE) === (b.user === undefined),
                    'an officer acceptance names its user, an authority acceptance none',
                  ),
                () => ok(r.stamp >= inv.stamp, 'it answers a version made before it'),
                () =>
                  ok(
                    toSecond(r.stamp) < (bodyOf(inv).expiration as number),
                    'it answers before the invitation expires',
                  ),
                () =>
                  !accepted ||
                  b.user === undefined ||
                  held.ofConcept(key(USER)).some((u) => bodyOf(u).id === b.user)
                    ? 'valid'
                    : { pending: `user ${String(b.user)} is not held yet` },
              ),
            ),
        );
      },
    );
  },

  [key(INVITATION_CANCELLATION)]: (r, held) =>
    shaped(r, ['authority'], () => {
      const b = bodyOf(r);
      return all(
        () => ok(text(b.authority), 'its authority is named'),
        () => ok(r.refs.length === 1, 'it names what it withdraws alone'),
        () =>
          named(r, 'cancels', held, (inv) =>
            all(
              () =>
                ok(
                  inv.concept === key(INVITATION) && bodyOf(inv).authority === b.authority,
                  'it withdraws an invitation of its authority',
                ),
              () => ok(r.entity === `${inv.entity}/cancellation`, 'its entity'),
              () => ok(r.stamp >= inv.stamp, 'it withdraws a version made before it'),
              () => senderOrRad(r, held, inv, b.authority),
            ),
          ),
      );
    }),

  [key(SIGNING_SESSION)]: (r, held) =>
    shaped(r, ['authority', 'scope', 'admin'], () => {
      const b = bodyOf(r);
      return all(
        () =>
          ok(
            text(b.authority) && SCOPES.has(String(b.scope)) && int(b.admin),
            'its authority, scope and administration are named',
          ),
        () => ok(r.refs.length === 1, 'it names its subject alone'),
        () =>
          named(r, 'subject', held, (p) =>
            p.concept === key(BALLOT_PROPOSAL)
              ? ballotSession(r, p, held, b)
              : all(
                  () => ok(p.concept === key(ADMIN_PROPOSAL), `no engine signs ${p.concept} yet`),
                  () =>
                    ok(
                      bodyOf(p).authority === b.authority && b.scope === RAD,
                      "it signs its authority's proposal at rad",
                    ),
                  () => ok(r.entity === `${p.entity}/signing/${String(b.scope)}`, 'its entity'),
                  () =>
                    generationOf(held, b.authority, b.admin, (named) =>
                      currentAt(held, b.authority, r.stamp, (g) =>
                        ok(
                          g.admin.id === named.admin.id && usersOf(g).includes(r.author),
                          'it is opened by an officer of the administration current when it opens',
                        ),
                      ),
                    ),
                ),
          ),
      );
    }),

  [key(COSIGN)]: (r, held) =>
    shaped(r, [], () =>
      all(
        () => ok(r.refs.length === 1, 'it names its session alone'),
        () =>
          named(r, 'cosigns', held, (s) => {
            if (s.concept !== key(SIGNING_SESSION)) return refused('it cosigns a signing session');
            const sb = bodyOf(s);
            return all(
              () => ok(r.entity === `${s.entity}/cosign/${r.author}`, 'its entity'),
              () =>
                generationOf(held, sb.authority, sb.admin, (g) =>
                  ok(
                    holdersIn(g, String(sb.scope)).includes(r.author),
                    "it is signed by an officer who holds the session's scope",
                  ),
                ),
            );
          }),
      ),
    ),

  [key(ADMIN_CANCELLATION)]: (r, held) =>
    shaped(r, ['authority', 'admin', 'user'], () => {
      const b = bodyOf(r);
      return all(
        () => ok(text(b.authority) && int(b.admin) && text(b.user), 'its fields are named'),
        () => ok(r.author === b.user, 'an officer signs their own cancellation'),
        () =>
          ok(
            r.entity ===
              `authority/${String(b.authority)}/admin/${canonicalOf(b.admin as number)}/cancellation`,
            'its entity',
          ),
        () => ok(r.refs.length === 1, 'it names what it cancels alone'),
        () =>
          named(r, 'cancels', held, (t) =>
            all(
              () =>
                ok(
                  (t.concept === key(ADMIN) || t.concept === key(ADMIN_PROPOSAL)) &&
                    bodyOf(t).authority === b.authority &&
                    bodyOf(t).effectiveAt === b.admin,
                  'it cancels the change it names',
                ),
              () =>
                ok(
                  (b.admin as number) > toSecond(r.stamp),
                  'the change has not taken effect when it is cancelled',
                ),
              () =>
                currentAt(held, b.authority, r.stamp, (g) =>
                  ok(
                    holdersIn(g, RAD).includes(r.author),
                    'it is signed by a rad officer of the current administration',
                  ),
                ),
            ),
          ),
      );
    }),

  [key(NETWORK)]: (r, held) =>
    shaped(r, NETWORK_FIELDS[Object.hasOwn(bodyOf(r), 'image') ? 1 : 0]!, () => {
      const b = bodyOf(r);
      const revised = targets(r, 'supersedes').length > 0;
      return all(
        () => ok(text(b.id) && text(b.authority) && text(b.name), 'its fields are named'),
        () => ok(strings(b.relays) && tsaList(b.tsas), 'its relays and TSAs are listed'),
        () =>
          ok(
            !Object.hasOwn(b, 'image') || (revised && imageRef(b.image)),
            'a revision may name an image by its url',
          ),
        () =>
          ok(
            int(b.tsaNeed) && b.tsaNeed >= 0 && b.tsaNeed <= (b.tsas as string[]).length,
            'it needs no more TSAs than it lists',
          ),
        () => ok(b.electionType === 'o' || b.electionType === 'a', 'its elections are o or a'),
        () => ok(r.entity === `network/${String(b.id)}`, 'its entity'),
        () =>
          ok(r.refs.length === (revised ? 2 : 1), 'it names its authority, and what it revises'),
        () =>
          namedOf(r, held, key(AUTHORITY), { id: b.authority }, (a) =>
            revised ? 'valid' : byFounder(r, a),
          ),
        () =>
          revised
            ? named(r, 'supersedes', held, (prev) =>
                all(
                  () =>
                    ok(
                      prev.concept === r.concept &&
                        prev.entity === r.entity &&
                        bodyOf(prev).authority === b.authority,
                      'it revises its own network',
                    ),
                  () => ok(prev.stamp < r.stamp, 'it is made after what it revises'),
                  () =>
                    currentAt(held, b.authority, r.stamp, (g) =>
                      all(
                        () =>
                          ok(
                            holdersIn(g, 'rn').includes(r.author),
                            'it is signed by an rn officer of the current administration',
                          ),
                        () =>
                          ok(
                            thresholdOf(g.admin, 'rn') === 1,
                            'one officer may revise the network alone',
                          ),
                      ),
                    ),
                ),
              )
            : 'valid',
      );
    }),
};

/** An officer invitation, as `invite-officer` writes it, and its resends. */
const officerInvitation = (r: Rec, held: PenLog): Verdict =>
  shaped(r, ['authority', 'type', 'name', 'title', 'scopes', 'expiration', 'inviteKey'], () => {
    const b = bodyOf(r);
    const resent = targets(r, 'supersedes').length > 0;
    return all(
      () => ok(text(b.authority) && b.type === OFFICER_INVITE, 'it is an officer invitation'),
      () =>
        ok(
          typeof b.name === 'string' &&
            PERSON_TEXT.test(b.name) &&
            typeof b.title === 'string' &&
            PERSON_TEXT.test(b.title),
          'it offers a name and a title',
        ),
      () => ok(scopesValid(b.scopes) && b.scopes.length > 0, 'its scopes are scopes, each once'),
      () =>
        ok(typeof b.inviteKey === 'string' && HASH.test(b.inviteKey), 'its key is 32 bytes of hex'),
      () => ok(int(b.expiration), 'it names its expiry'),
      () =>
        ok(
          r.entity === `authority/${String(b.authority)}/invitation/${String(b.inviteKey)}`,
          'its entity',
        ),
      () => ok(r.refs.length === (resent ? 2 : 1), 'it names its authority, and what it resends'),
      () => namedOf(r, held, key(AUTHORITY), { id: b.authority }, () => 'valid'),
      () =>
        resent
          ? named(r, 'supersedes', held, (prev) =>
              all(
                () =>
                  ok(
                    prev.concept === r.concept &&
                      prev.entity === r.entity &&
                      json(prev.body) === json(r.body),
                    'it resends the invitation it supersedes, unchanged',
                  ),
                () => ok(prev.stamp < r.stamp, 'it is made after what it resends'),
                () =>
                  ok(
                    toSecond(r.stamp) < (b.expiration as number),
                    'it is resent before the invitation expires',
                  ),
                () => senderOrRad(r, held, prev, b.authority),
              ),
            )
          : all(
              () =>
                ok(
                  b.expiration === r.stamp + INVITATION_SPAN_MS,
                  'it expires an hour after it is made',
                ),
              () =>
                currentAt(held, b.authority, r.stamp, (g) =>
                  ok(
                    usersOf(g).includes(r.author),
                    'it is sent by an officer of the current administration',
                  ),
                ),
            ),
    );
  });

/**
 * A keyholder seat invitation, as `invite-keyholder` writes it: of an election proposal of its
 * authority, by an officer of the current administration, valid for one of the offered presets.
 */
const seatInvitation = (r: Rec, held: PenLog): Verdict =>
  shaped(r, ['authority', 'type', 'election', 'name', 'expiration', 'inviteKey'], () => {
    const b = bodyOf(r);
    return all(
      () => ok(typeof b.name === 'string' && SEAT_NAME.test(b.name), 'it names the seat'),
      () =>
        ok(typeof b.inviteKey === 'string' && HASH.test(b.inviteKey), 'its key is 32 bytes of hex'),
      () =>
        ok(
          int(b.expiration) && presetExpiry(r.stamp, b.expiration as number),
          'it expires after one of the offered validities',
        ),
      () => ok(r.refs.length === 1, 'it names only its election'),
      () =>
        namedOf(
          r,
          held,
          key(ELECTION_PROPOSAL),
          { authority: b.authority, election: b.election },
          (p) =>
            all(
              () => ok(r.entity === seatEntity(p, String(b.inviteKey)), 'its entity'),
              () =>
                currentAt(held, b.authority, r.stamp, (g) =>
                  ok(
                    usersOf(g).includes(r.author),
                    'it is sent by an officer of the current administration',
                  ),
                ),
            ),
        ),
    );
  });

const CEREMONY_REQUEST_FIELDS = ['election', 'registrant', 'key', 'sealedTo', 'envelope'];
const envelope = (x: unknown): x is Envelope =>
  fields(x, ['epk', 'nonce', 'ct']) &&
  HASH.test(String((x as Envelope).epk)) &&
  /^[0-9a-f]{48}$/.test(String((x as Envelope).nonce)) &&
  /^(?:[0-9a-f]{2}){17,8192}$/.test(String((x as Envelope).ct));

/**
 * A voter's sealed registration request (track 3): self-keyed (its author is its key's user id),
 * of an election proposal whose registration is still open, sealed to the intake key of an
 * officer of that election's authority.
 */
const ceremonyRequest = (r: Rec, held: PenLog): Verdict => {
  const b = r.body as CeremonyRequestBody;
  return all(
    () =>
      ok(typeof b.registrant === 'string' && UUID.test(b.registrant), 'its registrant is a UUID'),
    () => ok(typeof b.key === 'string' && HASH.test(b.key), 'its key is 32 bytes of hex'),
    () => ok(r.author === userIdOf(b.key), "its author is its key's user id"),
    () => ok(envelope(b.envelope), 'its envelope is sealed'),
    () => ok(typeof b.sealedTo === 'string' && HASH.test(b.sealedTo), 'its intake key'),
    () => ok(r.refs.length === 1, 'it names only its election proposal'),
    () =>
      named(r, 'of', held, (p) => {
        if (p.concept !== key(ELECTION_PROPOSAL)) return refused('it is of an election proposal');
        const e = p.body as ElectionProposalBody;
        return all(
          () => ok(b.election === e.election, "it names its proposal's election"),
          () => ok(r.entity === requestEntity(p.entity, b.registrant), "a request's entity"),
          () => ok(r.stamp < e.timeline.registrationEnds, 'it is made before registration ends'),
          () => {
            const k = held
              .ofConcept(key(USER_ENCRYPTION_KEY))
              .find((t) => (t.body as EncryptionKeyBody).key === b.sealedTo);
            if (!k) return { pending: `intake key ${b.sealedTo} is not held yet` };
            const m = managersOf(held, e.authority, r.stamp, 'vrg');
            const officer = (k.body as EncryptionKeyBody).user;
            if (!m || !m.officers.includes(officer))
              return { pending: `${officer} is not held as a vrg officer of ${e.authority}` };
            return 'valid';
          },
        );
      }),
  );
};

const ATTESTATION_REFUSALS = ['token-attestation-refused', 'platform-attestation-refused'];

/** Whether a record's author is a `vrg` officer of the authority whose election a request is for. */
/** Whether a record's author is a `vrg` officer of an authority when it was made. */
const vrgOf = (r: Rec, authority: string, held: PenLog): Verdict => {
  const m = managersOf(held, authority, r.stamp, 'vrg');
  if (!m || !m.officers.includes(r.author))
    return { pending: `${r.author} is not held as a vrg officer of ${authority}` };
  return 'valid';
};

/** One request's steps, one step's challenges and one challenge's answers, among all that are held. */
const stepsOn = naming(key(ASSOCIATION_DECISION), 'decides');
const challengesOf = naming(key(ATTESTATION_CHALLENGE), 'of');
const answersTo = naming(key(ATTESTATION_ANSWER), 'answers');

/**
 * The association's arrows (ADR-0001 §2, law B4): `p→c`, then `c→a` or `c→r`, and re-association's
 * direct `p→r` when an officer does not approve it. An `a` or an attestation refusal follows a `c`
 * step on the same request whose challenge is held, and an `a` follows its answer too. Read from
 * what is held, never from what is missing: a step whose predecessor has not arrived waits for it.
 */
const associationArrow = (r: Rec, q: Rec, held: PenLog): Verdict => {
  const b = r.body as AssociationDecisionBody;
  if (b.status === 'c' || (b.status === 'r' && b.refusal === NOT_APPROVED)) return 'valid';
  const steps = stepsOn(held, q.id).filter(
    (s) => (s.body as AssociationDecisionBody).status === 'c' && s.stamp <= r.stamp,
  );
  if (steps.length === 0) return { pending: `no challenge step on ${q.id} is held yet` };
  if (b.status !== 'a') return 'valid';
  const answered = steps
    .flatMap((s) => challengesOf(held, s.id))
    .some((c) => answersTo(held, c.id).length > 0);
  return answered ? 'valid' : { pending: `the challenge on ${q.id} is not answered yet` };
};

/** The vrg check for an association request: its registration's authority, or a re-association's. */
const byVrgFor = (r: Rec, q: Rec, held: PenLog): Verdict =>
  isReassociation(q)
    ? vrgOf(r, q.body.authority, held)
    : named(q, 'of', held, (req) => byVrg(r, req, held));

/** A voter's device asks to take over a registration (track 3, re-association). */
const reassociationRequest = (r: Rec, held: PenLog): Verdict => {
  const b = r.body as ReassociationBody;
  return all(
    () => ok(typeof b.request === 'string' && UUID.test(b.request), 'its request id is a UUID'),
    () => ok(typeof b.key === 'string' && HASH.test(b.key), 'its key is 32 bytes of hex'),
    () => ok(b.deviceKey === b.key, 'its device key is its key (deviation X8)'),
    () => ok(r.author === userIdOf(b.key), "its author is its key's user id"),
    () => ok(envelope(b.envelope), 'its evidence is sealed'),
    () => ok(typeof b.sealedTo === 'string' && HASH.test(b.sealedTo), 'its intake key'),
    () => ok(r.entity === reassociationEntity(b.authority, b.request), "a request's entity"),
    () => ok(r.refs.length === 1, 'it names only the intake key it is sealed to'),
    () =>
      named(r, 'of', held, (k) => {
        if (
          k.concept !== key(USER_ENCRYPTION_KEY) ||
          (k.body as EncryptionKeyBody).key !== b.sealedTo
        )
          return refused('it is of the intake key it is sealed to');
        const officer = (k.body as EncryptionKeyBody).user;
        const m = managersOf(held, b.authority, r.stamp, 'vrg');
        if (!m || !m.officers.includes(officer))
          return { pending: `${officer} is not held as a vrg officer of ${b.authority}` };
        return 'valid';
      }),
  );
};

const byVrg = (r: Rec, req: Rec, held: PenLog): Verdict =>
  named(req, 'of', held, (p) => {
    const authority = (p.body as ElectionProposalBody).authority;
    const m = managersOf(held, authority, r.stamp, 'vrg');
    if (!m || !m.officers.includes(r.author))
      return { pending: `${r.author} is not held as a vrg officer of ${authority}` };
    return 'valid';
  });

/** An officer's decision on a ceremony request: a confirmed checklist, a reason only to refuse. */
/** An officer removes an attestation challenge: a vrg officer of the request's authority. */
const challengeRetraction = (r: Rec, c: Rec, held: PenLog): Verdict =>
  all(
    () => ok(r.entity === retractionEntity(c), "a retraction's entity"),
    () =>
      named(c, 'of', held, (step) =>
        named(step, 'decides', held, (q) => named(q, 'of', held, (req) => byVrg(r, req, held))),
      ),
  );

/** An officer removes a device's association: a vrg officer of the request's authority. */
const associationRetraction = (r: Rec, a: Rec, held: PenLog): Verdict =>
  all(
    () => ok(r.entity === retractionEntity(a), "a retraction's entity"),
    () => named(a, 'of', held, (q) => byVrgFor(r, q, held)),
  );

const ceremonyDecision = (r: Rec, held: PenLog): Verdict => {
  const b = r.body as CeremonyDecisionBody;
  const items = Array.isArray(b.checklist) ? b.checklist : [];
  return all(
    () => ok(b.outcome === 'a' || b.outcome === 'r', 'its outcome is a or r'),
    () =>
      ok(
        Array.isArray(b.checklist) &&
          json(items) === json(CHECKLIST_ITEMS.filter((i) => items.includes(i))) &&
          checklistGateMet(items),
        'its checklist is canonical and met',
      ),
    () =>
      ok(
        b.outcome === 'r' ? HASH.test(String(b.reasonDigest)) : b.reasonDigest === '',
        'a refusal names its reason by digest, an approval none',
      ),
    () => ok(r.refs.length === 1, 'a decision names only its request'),
    () =>
      named(r, 'decides', held, (req) => {
        if (req.concept !== key(REGISTRATION_REQUEST) || !fields(req.body, CEREMONY_REQUEST_FIELDS))
          return refused("it decides a ceremony's registration request");
        return all(
          () => ok(r.entity === decisionEntity(req.entity), "a decision's entity"),
          () => byVrg(r, req, held),
        );
      }),
  );
};

const VALIDATORS: Readonly<Record<string, Validator>> = {
  ...GOVERNANCE,
  [key(ELECTION)]: (r) =>
    shaped(r, ELECTION_FIELDS, () => {
      const b = r.body as ElectionBody;
      let bad: string | null;
      try {
        bad = electionRefusal(b);
      } catch {
        bad = 'its body is not an election';
      }
      return all(
        () => ok(bad === null, bad ?? ''),
        () => ok(strings(b.officers) && b.officers.includes(r.author), 'its author is an officer'),
        () => ok(strings(b.keyholders), 'its keyholders are named'),
        () => ok(r.entity === `election/${b.title}`, "an election's entity is election/<title>"),
        () => ok(r.refs.length === 0, 'an election names no record'),
      );
    }),

  // The ceremony's request (track 3) or the in-process core's `{election}`, by its fields.
  [key(REGISTRATION_REQUEST)]: (r, held) =>
    fields(r.body, CEREMONY_REQUEST_FIELDS)
      ? ceremonyRequest(r, held)
      : shaped(r, ['election'], () =>
          election(held, (r.body as RequestBody).election, (_e, id) =>
            all(
              () =>
                ok(
                  r.entity === `${id}/voter/${r.author}`,
                  "a request's entity is <election>/voter/<author>",
                ),
              () => ok(r.refs.length === 0, 'a request names no record'),
            ),
          ),
        ),

  // A device's association request (track 3): by the voter of the request it is `of`.
  [key(ASSOCIATION_REQUEST)]: (r, held) =>
    fields(r.body, REASSOCIATION_FIELDS)
      ? reassociationRequest(r, held)
      : shaped(r, ['election', 'registrant', 'request', 'deviceKey'], () => {
          const b = r.body as AssociationRequestBody;
          return all(
            () =>
              ok(typeof b.request === 'string' && UUID.test(b.request), 'its request id is a UUID'),
            () => ok(typeof b.deviceKey === 'string' && HASH.test(b.deviceKey), 'its device key'),
            () => ok(r.refs.length === 1, 'it names only its registration request'),
            () =>
              named(r, 'of', held, (q) => {
                if (
                  q.concept !== key(REGISTRATION_REQUEST) ||
                  !fields(q.body, CEREMONY_REQUEST_FIELDS)
                )
                  return refused("it is of a ceremony's registration request");
                const qb = q.body as CeremonyRequestBody;
                return all(
                  () => ok(q.author === r.author, 'its author made the request'),
                  () =>
                    ok(
                      b.election === qb.election && b.registrant === qb.registrant,
                      "it names its request's election and registrant",
                    ),
                  () => ok(r.entity === associationEntity(q.entity, b.request), 'its entity'),
                );
              }),
          );
        }),

  // A decision on the ceremony's request (track 3), or on the in-process core's, by its request.
  [key(REGISTRATION_DECISION)]: (r, held) =>
    fields(r.body, ['outcome', 'checklist', 'reasonDigest'])
      ? ceremonyDecision(r, held)
      : shaped(r, ['outcome'], () =>
          named(r, 'decides', held, (req) => {
            if (
              req.concept !== key(REGISTRATION_REQUEST) ||
              fields(req.body, CEREMONY_REQUEST_FIELDS)
            )
              return refused("only the core's registration request is decided by outcome alone");
            const b = r.body as DecisionBody;
            return election(held, (req.body as RequestBody).election, (e) =>
              all(
                () => officer(e, r),
                () => ok(r.entity === req.entity, 'a decision has the entity of its request'),
                () => ok(b.outcome === 'a' || b.outcome === 'r', 'its outcome is a or r'),
                () => ok(r.refs.length === 1, 'a decision names only its request'),
              ),
            );
          }),
        ),

  // An officer's step on an association request (track 3): a challenge, or a decision.
  [key(ASSOCIATION_DECISION)]: (r, held) =>
    named(r, 'decides', held, (q) => {
      if (q.concept !== key(ASSOCIATION_REQUEST))
        return refused('it decides an association request');
      const reassociating = isReassociation(q);
      return shaped(
        r,
        reassociating ? ['status', 'refusal', 'registrant'] : ['status', 'refusal'],
        () => {
          const b = r.body as ReassociationStepBody;
          return all(
            () => ok(['c', 'a', 'r'].includes(b.status), 'its status is c, a or r'),
            () =>
              ok(
                b.status !== 'r'
                  ? b.refusal === ''
                  : reassociating
                    ? [NOT_APPROVED, ...ATTESTATION_REFUSALS].includes(String(b.refusal))
                    : ATTESTATION_REFUSALS.includes(String(b.refusal)),
                'a refusal says why, and nothing else does',
              ),
            () =>
              ok(
                !reassociating ||
                  (b.status === 'r' ? b.registrant === '' : UUID.test(String(b.registrant))),
                'a re-association step names the registrant it resolved',
              ),
            () => ok(r.refs.length === 1, 'it names only its association request'),
            () => ok(r.entity === decisionEntity(q.entity), "a step's entity"),
            () => byVrgFor(r, q, held),
            () => associationArrow(r, q, held),
          );
        },
      );
    }),

  // The challenge of a `c` step, by the officer who took it.
  [key(ATTESTATION_CHALLENGE)]: (r, held) =>
    shaped(r, ['nonce'], () =>
      all(
        () =>
          ok(HASH.test(String((r.body as ChallengeBody).nonce)), 'its nonce is 32 bytes of hex'),
        () => ok(r.refs.length === 1, 'it names only its step'),
        () =>
          named(r, 'of', held, (step) =>
            all(
              () =>
                ok(
                  step.concept === key(ASSOCIATION_DECISION) &&
                    (step.body as AssociationDecisionBody).status === 'c',
                  'it is of a challenge step',
                ),
              () => ok(step.author === r.author, 'the officer who took the step'),
              () => ok(r.entity === challengeEntity(step.entity), "a challenge's entity"),
            ),
          ),
      ),
    ),

  // A device's answer to its challenge, by the voter whose association request it is.
  [key(ATTESTATION_ANSWER)]: (r, held) =>
    shaped(r, ['kind', 'nonce'], () => {
      const b = r.body as AnswerBody;
      return all(
        () => ok(b.kind === 'token', 'its kind is token'),
        () => ok(r.refs.length === 1, 'it names only its challenge'),
        () =>
          named(r, 'answers', held, (c) => {
            if (c.concept !== key(ATTESTATION_CHALLENGE)) return refused('it answers a challenge');
            return all(
              () =>
                ok(b.nonce === (c.body as ChallengeBody).nonce, "it signs the challenge's nonce"),
              () => ok(r.entity === answerEntity(c.entity), "an answer's entity"),
              () =>
                named(c, 'of', held, (step) =>
                  named(step, 'decides', held, (q) =>
                    ok(q.author === r.author, 'the voter whose association request it is'),
                  ),
                ),
            );
          }),
      );
    }),

  // A registrant an approval enacts, or a lifecycle action on one, by a vrg officer (track 3).
  [key(REGISTRANT)]: (r, held) =>
    shaped(r, ['registrant', 'status', 'expiration', 'tiers'], () => {
      const b = r.body as RegistrantBody;
      const prior = targets(r, 'supersedes');
      return all(
        () => ok(REGISTRANT_STATUSES.includes(b.status), 'its status is a, s or r'),
        () =>
          ok(
            fields(b.tiers, ['public', 'selective', 'private']) &&
              [b.tiers.public, b.tiers.selective, b.tiers.private].every(
                (d) => typeof d === 'string' && /^[0-9a-f]{64}$/.test(d),
              ),
            'it binds the digests of its public, selective and private tiers',
          ),
        () =>
          ok(
            typeof b.expiration === 'string' &&
              !Number.isNaN(Date.parse(b.expiration)) &&
              new Date(b.expiration).toISOString() === b.expiration,
            'its expiration is an ISO instant in UTC',
          ),
        () =>
          ok(
            r.refs.length === 1 + prior.length && prior.length <= 1,
            'it names its decision and at most the registrant it supersedes',
          ),
        () =>
          named(r, 'enacts', held, (d) => {
            if (
              d.concept !== key(REGISTRATION_DECISION) ||
              (d.body as CeremonyDecisionBody).outcome !== 'a'
            )
              return refused('it enacts an approval');
            return named(d, 'decides', held, (req) =>
              all(
                () =>
                  ok(
                    isCeremonyRequest(req) && req.body.registrant === b.registrant,
                    'it is the registrant of the request approved',
                  ),
                () => ok(r.entity === registrantEntity(req.entity), "a registrant's entity"),
                () => byVrg(r, req, held),
              ),
            );
          }),
        () =>
          prior.length === 0
            ? ok(b.status === 'a', 'an approval enacts an active registrant')
            : named(r, 'supersedes', held, (p) =>
                ok(
                  p.concept === key(REGISTRANT) &&
                    p.entity === r.entity &&
                    json(targets(p, 'enacts')) === json(targets(r, 'enacts')) &&
                    json((p.body as RegistrantBody).tiers) === json(b.tiers),
                  'it supersedes the same registrant, with the same tiers',
                ),
              ),
      );
    }),

  // A device's association, enacted by an officer's `a` step on its request (track 3).
  [key(ASSOCIATION)]: (r, held) =>
    shaped(r, ['registrant', 'deviceKey', 'expiration'], () => {
      const b = r.body as AssociationBody;
      const prior = targets(r, 'supersedes');
      return all(
        () =>
          ok(
            typeof b.expiration === 'string' &&
              !Number.isNaN(Date.parse(b.expiration)) &&
              new Date(b.expiration).toISOString() === b.expiration,
            'its expiration is an ISO instant in UTC',
          ),
        () =>
          ok(
            r.refs.length === 2 + prior.length,
            'it names its request, the step that enacts it and the associations it supersedes',
          ),
        () =>
          named(r, 'of', held, (q) => {
            if (q.concept !== key(ASSOCIATION_REQUEST))
              return refused('it is of an association request');
            const qb = q.body as AssociationRequestBody;
            return all(
              () =>
                ok(
                  qb.deviceKey === b.deviceKey &&
                    (isReassociation(q) || qb.registrant === b.registrant),
                  "it binds its request's device key and registrant",
                ),
              () => ok(r.entity === associationRecordEntity(q.entity), "an association's entity"),
              () =>
                named(r, 'enacts', held, (step) =>
                  ok(
                    step.concept === key(ASSOCIATION_DECISION) &&
                      (step.body as AssociationDecisionBody).status === 'a' &&
                      targets(step, 'decides')[0] === q.id &&
                      step.author === r.author &&
                      (!isReassociation(q) ||
                        (step.body as ReassociationStepBody).registrant === b.registrant),
                    "it enacts its officer's a step on that request, for its registrant",
                  ),
                ),
            );
          }),
        ...prior.map((t) => (): Verdict => {
          const p = held.get(t);
          if (!p) return awaits(t);
          return ok(
            p.concept === key(ASSOCIATION) &&
              (p.body as AssociationBody).registrant === b.registrant,
            'it supersedes an association of the same registrant',
          );
        }),
      );
    }),

  // A registrant's public tier, by the officer who enacted it.
  [key(REGISTRANT_PUBLIC)]: (r, held) => {
    const b = r.body as RegistrantPublicBody;
    const keys = obj(b) ? Object.keys(b) : [];
    return all(
      () =>
        ok(
          keys.includes('registrant') &&
            keys.includes('extraFields') &&
            keys.every((k) =>
              ['registrant', 'lastName', 'firstName', 'district', 'extraFields'].includes(k),
            ),
          'its body is a registrant, its public names and its extra fields',
        ),
      () =>
        ok(
          ['lastName', 'firstName', 'district'].every(
            (k) =>
              !keys.includes(k) || typeof (b as unknown as Record<string, unknown>)[k] === 'string',
          ) && obj(b.extraFields),
          'its names are text and its extra fields an object',
        ),
      () => ok(r.refs.length === 1, 'it names only its registrant'),
      () =>
        named(r, 'of', held, (g) =>
          all(
            () =>
              ok(
                g.concept === key(REGISTRANT) &&
                  (g.body as RegistrantBody).registrant === b.registrant,
                'it is of its registrant',
              ),
            () => ok(g.author === r.author, 'by the officer who enacted it'),
            () => ok(r.entity === publicEntity(g.entity), "a public tier's entity"),
            () =>
              ok(
                tierDigest(r.body) === (g.body as RegistrantBody).tiers?.public,
                "it is the public tier its registrant's digest names",
              ),
          ),
        ),
    );
  },

  [key(ROLL_FINAL)]: (r, held) =>
    shaped(r, ['election', 'voters'], () => {
      const b = r.body as RollBody;
      return election(held, b.election, (e, id) =>
        all(
          () => officer(e, r),
          () => ok(r.entity === `${id}/roll`, "a roll's entity is <election>/roll"),
          () => ok(only(r, 'seals', id), 'it seals its election'),
          () => ok(strings(b.voters), 'its voters are named'),
        ),
      );
    }),

  [key(ELECTION_WITNESS)]: (r, held) =>
    shaped(r, ['election', 'tsa', 'key'], () =>
      ofProposal(r, held, () => {
        const b = r.body as { tsa: unknown; key: unknown };
        return all(
          () => ok(HASH.test(String(b.key)), 'its key is 32 bytes of hex'),
          () => ok(b.tsa === userIdOf(String(b.key)), 'its TSA is named by its key'),
          () =>
            ok(
              r.entity ===
                `${String((r.body as { election: unknown }).election)}/witness/${String(b.tsa)}`,
              "a declaration's entity is <election>/witness/<tsa>",
            ),
        );
      }),
    ),

  [key(WITNESS_STAMP)]: (r, held) => {
    const b = r.body as { event: string; at: number; block?: string };
    if (b.event === 'block') {
      return shaped(r, ['event', 'at', 'block'], () => {
        const [id] = targets(r, 'seals');
        const block = id === undefined ? undefined : held.get(id);
        if (id === undefined || b.block !== id) return refused('a block stamp names its block');
        // The stamp and its block come from different peers: a stamp that is first waits.
        if (!block) return awaits(id);
        if (block.concept !== key(VOTE_BLOCK)) return refused('a block stamp names its block');
        return election(held, (block.body as BlockBody).election, (e) =>
          all(
            () => ok(only(r, 'seals', id), 'a block stamp names only its block'),
            () => ok(e.tsas.includes(r.author), `${r.author} is not a TSA of this election`),
            () => ok(r.entity === `${id}/timestamp`, "a block stamp's entity is <block>/timestamp"),
            () => ok(b.at === r.stamp, 'a stamp is stamped at the time it witnesses'),
          ),
        );
      });
    }
    return shaped(r, ['event', 'at'], () => {
      const sb = r.body as StampBody;
      const [id] = targets(r, 'seals');
      return election(held, id, (e, eid) =>
        all(
          () => ok(only(r, 'seals', eid), 'a stamp names only its election'),
          () => ok(e.tsas.includes(r.author), `${r.author} is not a TSA of this election`),
          () =>
            ok(
              sb.event === 'drafts_close' || sb.event === 'polls_closed',
              'it stamps drafts_close or polls_closed',
            ),
          () => ok(r.entity === `${eid}/${sb.event}`, "a stamp's entity is <election>/<event>"),
          () => ok(sb.at === r.stamp, 'a stamp is stamped at the time it witnesses'),
        ),
      );
    });
  },

  [key(DKG_COMMIT)]: (r, held) =>
    ceremony(
      r,
      held,
      ['election', 'attempt', 'digest'],
      (id) => `${id}/dkg/${attemptOf(r)}/${r.author}/commit`,
      () =>
        all(
          () => attemptValid(r),
          () => ok(r.refs.length === 0, 'a round-0 digest names no record'),
          () =>
            ok(HASH.test(String((r.body as CommitBody).digest)), 'its digest is 32 bytes of hex'),
        ),
    ),

  [key(DKG_COMMITMENT)]: (r, held) =>
    ceremony(
      r,
      held,
      ['election', 'attempt', 'commitment', 'transportKey'],
      (id) => `${id}/dkg/${attemptOf(r)}/${r.author}`,
      () => {
        const b = r.body as CommitmentBody;
        return all(
          () => attemptValid(r),
          () => ok(r.refs.length === 0, 'a commitment names no record'),
          () => ok(text(b.transportKey), 'it names a transport key'),
          () => {
            // Round 1 reveals what round 0 committed to.
            const commit = held
              .ofConcept(key(DKG_COMMIT))
              .find(
                (c) =>
                  c.author === r.author &&
                  (c.body as CommitBody).election === b.election &&
                  (c.body as CommitBody).attempt === b.attempt,
              );
            if (!commit) return { pending: 'its round-0 digest is not held yet' };
            return ok(
              (commit.body as CommitBody).digest === revealDigest(b),
              'it hashes to its round-0 digest',
            );
          },
          () =>
            ok(
              fields(b.commitment, ['identifier', 'commitment', 'proofOfKnowledge']) &&
                text(b.commitment.identifier) &&
                strings(b.commitment.commitment) &&
                text(b.commitment.proofOfKnowledge),
              'its commitment has an identifier, coefficients and a proof of knowledge',
            ),
        );
      },
    ),

  [key(DKG_SHARE)]: (r, held) => {
    const to = (r.body as Partial<ShareBody> | null)?.to;
    return ceremony(
      r,
      held,
      ['election', 'attempt', 'to', 'box'],
      (id) => `${id}/dkg/${attemptOf(r)}/${r.author}/${String(to)}`,
      (e) => {
        const b = r.body as ShareBody;
        return all(
          () => attemptValid(r),
          () => ok(r.refs.length === 0, 'a share names no record'),
          () =>
            ok(
              typeof to === 'string' && to !== r.author && e.keyholders.includes(to),
              'it is sealed to another keyholder of its election',
            ),
          () =>
            ok(
              fields(b.box, ['epk', 'nonce', 'ct']) &&
                text(b.box.epk) &&
                text(b.box.nonce) &&
                text(b.box.ct),
              'it is a sealed box',
            ),
        );
      },
    );
  },

  [key(DKG_COMPLAINT)]: (r, held) => {
    const against = (r.body as Partial<ComplaintBody> | null)?.against;
    return ceremony(
      r,
      held,
      ['election', 'attempt', 'against', 'transportSecret'],
      (id) => `${id}/dkg/${attemptOf(r)}/complaint/${r.author}/${String(against)}`,
      (e) =>
        all(
          () => attemptValid(r),
          () => ok(r.refs.length === 0, 'a complaint names no record'),
          () =>
            ok(
              typeof against === 'string' && against !== r.author && e.keyholders.includes(against),
              'it names another keyholder of its election',
            ),
          () =>
            ok(
              text((r.body as ComplaintBody).transportSecret),
              'it reveals the transport secret it was sealed to',
            ),
        ),
    );
  },

  [key(DKG_ACK)]: (r, held) =>
    ceremony(
      r,
      held,
      ['election', 'attempt'],
      (id) => `${id}/dkg/${attemptOf(r)}/${r.author}/ack`,
      () =>
        all(
          () => attemptValid(r),
          () => ok(r.refs.length === 0, 'an acknowledgement names no record'),
        ),
    ),

  [key(DKG_RESULT)]: (r, held) =>
    ceremony(
      r,
      held,
      ['election', 'attempt', 'groupKey', 'verifyingShares'],
      (id) => `${id}/key/${attemptOf(r)}`,
      (e) => {
        const b = r.body as KeyBody;
        // Published only when every keyholder of the attempt stated this key (F7).
        const stated = held
          .ofConcept(key(ELECTION_KEY))
          .filter(
            (k) =>
              (k.body as KeyBody).election === b.election &&
              (k.body as KeyBody).attempt === b.attempt,
          );
        const same = (k: Rec): boolean =>
          canonicalJson([(k.body as KeyBody).groupKey, (k.body as KeyBody).verifyingShares]) ===
          canonicalJson([b.groupKey, b.verifyingShares]);
        return all(
          () => attemptValid(r),
          () => ok(r.refs.length === 0, 'a published key names no record'),
          () => ok(stated.every(same), 'no keyholder stated another key'),
          () => {
            const by = new Set(stated.map((k) => k.author));
            const live = e.keyholders.filter((k) => by.has(k));
            return live.length >= Math.max(2, e.keyholderNeed) && stated.length > 0
              ? 'valid'
              : { pending: 'not every keyholder stated the key yet' };
          },
        );
      },
    ),

  [key(ELECTION_KEY)]: (r, held) =>
    ceremony(
      r,
      held,
      ['election', 'attempt', 'groupKey', 'verifyingShares'],
      (id) => `${id}/key/${attemptOf(r)}/${r.author}`,
      () => {
        const b = r.body as { election: string; groupKey: unknown; verifyingShares: unknown };
        return all(
          () => attemptValid(r),
          () => ok(only(r, 'cosigns', b.election), 'it co-signs its election'),
          () => ok(text(b.groupKey), 'it names the group key'),
          () =>
            ok(
              obj(b.verifyingShares) && Object.values(b.verifyingShares).every(text),
              'it names each verifying share',
            ),
        );
      },
    ),

  [key(KEY_RELEASE)]: (r, held) =>
    ceremony(
      r,
      held,
      ['election', 'share'],
      (id) => `${id}/release/${r.author}`,
      () => {
        const b = r.body as ReleaseBody;
        return all(
          () => ok(r.refs.length === 0, 'a release names no record'),
          () =>
            ok(
              fields(b.share, ['identifier', 'signingShare']) &&
                text(b.share.identifier) &&
                text(b.share.signingShare),
              'it releases one key share',
            ),
        );
      },
    ),

  [key(VOTE_BLOCK)]: (r, held) =>
    shaped(r, ['election', 'ballot', 'votes', 'voters'], () => {
      const b = r.body as BlockBody;
      return election(held, b.election, (e, id) => {
        // An election a daemon seats lists no ballots: its ballots are its ballot proposals.
        const proposed = held
          .ofConcept(key(BALLOT_PROPOSAL))
          .some(
            (p) =>
              (p.body as BallotProposalBody).election === id &&
              (p.body as BallotProposalBody).ballot === b.ballot,
          );
        const ballot =
          e.ballots.find((x) => x.id === b.ballot) ?? (proposed ? { id: b.ballot } : null);
        if (!ballot) return refused('it names no ballot of its election');
        const { votes, voters } = b;
        return all(
          () => ok(strings(votes) && strings(voters), 'its votes and voters are named'),
          () =>
            ok(
              votes.length === voters.length && voters.length > 0,
              'it holds as many votes as voters',
            ),
          () => ok(sorted(votes) && sorted(voters), 'votes and voters are each sorted'),
          () => ok(new Set(voters).size === voters.length, 'no voter twice'),
          () =>
            ok(
              r.entity === `${id}/${ballot.id}/block`,
              "a block's entity is <election>/<ballot>/block",
            ),
          () => ok(r.refs.length === 0, 'a block names no record'),
          // The pool writes a block once, as its first voter: another voter of it cannot write it again.
          // A daemon's voter is a registrant and signs as its associated device (`signsFor`).
          () => signsFor(held, r.author, voters[0] as string),
        );
      });
    }),

  [key(VOTE_BLOCK_VOTER)]: (r, held) =>
    shaped(r, ['election', 'ballot', 'block', 'voter'], () => {
      const b = r.body as BlockVoterBody;
      return all(
        () =>
          ok(
            [b.election, b.ballot, b.block, b.voter].every(text),
            'it names an election, a ballot, a block and a voter',
          ),
        () =>
          ok(
            r.entity === blockVoterEntity(b.election, b.ballot, b.block, b.voter),
            "a consent's entity is <election>/<ballot>/block/<block>/<voter>",
          ),
        () => ok(only(r, 'of', b.block), 'it is of its block alone'),
        () =>
          named(r, 'of', held, (t) => {
            const k = t.body as BlockBody;
            return ok(
              t.concept === key(VOTE_BLOCK) &&
                k.election === b.election &&
                k.ballot === b.ballot &&
                k.voters.includes(b.voter),
              'it is of a block of its election and ballot that holds its voter',
            );
          }),
        () => signsFor(held, r.author, b.voter),
      );
    }),

  [key(RESULT_SEAL)]: (r, held) =>
    shaped(r, ['election', 'root', 'blocks', 'removals'], () => {
      const b = r.body as ResultBody;
      return election(held, b.election, (e, id) =>
        all(
          () => officer(e, r),
          () => ok(typeof b.root === 'string' && HASH.test(b.root), 'it seals a tally root'),
          () =>
            ok(
              [b.blocks, b.removals].every(
                (x) => strings(x) && x.every((i) => HASH.test(i)) && ascending(x),
              ),
              'it lists blocks and removals by id, sorted, none twice',
            ),
          () => ok(r.entity === `${id}/result`, "a result's entity is <election>/result"),
          () => ok(only(r, 'seals', id), 'it seals its election'),
        ),
      );
    }),

  [key(ANCHOR)]: (r, held) =>
    shaped(r, ['election', 'setHash', 'store'], () => {
      const b = r.body as AnchorBody;
      return election(held, b.election, (e, id) =>
        all(
          () => officer(e, r),
          () => ok(typeof b.setHash === 'string' && HASH.test(b.setHash), 'it anchors a hash'),
          () => ok(text(b.store), 'it names the store'),
          () => ok(r.entity === `${id}/anchor`, "an anchor's entity is <election>/anchor"),
          () => ok(only(r, 'subject', id), 'it names its election'),
        ),
      );
    }),

  // A registration question of a proposed election (plan 2.2; upstream's default questions), by
  // one of the officers who may write its proposal.
  [key(REGISTRATION_FIELD)]: (r, held) =>
    shaped(r, ['election', 'fieldName', 'tier', 'requirement'], () => {
      const b = r.body as FieldBody;
      return all(
        () => ok(typeof b.fieldName === 'string' && FIELD_NAME.test(b.fieldName), 'its name'),
        () => ok(TIERS.includes(b.tier), 'its tier is public, selective or private'),
        () => ok(REQUIREMENTS.includes(b.requirement), 'it is required or optional'),
        () => ok(r.refs.length === 1, 'it names only its election'),
        () =>
          ofProposal(r, held, (p) =>
            ok(r.entity === fieldEntity(p.entity, b.fieldName), "a question's entity"),
          ),
      );
    }),

  // A submitted ballot (plan 2.2): by one of the authority's `ceb` officers, of its election's
  // proposal, on or before the ballot deadline, saying truly whether its submitter signed.
  [key(BALLOT_PROPOSAL)]: (r, held) =>
    shaped(
      r,
      ['election', 'ballot', 'description', 'districts', 'questions', 'submitterSigned'],
      () => {
        const b = r.body as BallotProposalBody;
        let bad: string | null;
        try {
          bad = ballotRefusal(b);
        } catch {
          bad = 'its body is not a ballot';
        }
        return all(
          () => ok(bad === null, bad ?? ''),
          () => ok(r.refs.length === 1, 'it names only its election'),
          () =>
            named(r, 'of', held, (p) => {
              if (p.concept !== key(ELECTION_PROPOSAL))
                return refused('it is of an election proposal');
              const e = p.body as ElectionProposalBody;
              return all(
                () => ok(b.election === e.election, "it names its proposal's election"),
                () => ok(r.entity === ballotEntity(p.entity, b.ballot), "a ballot's entity"),
                () => ok(r.stamp <= e.ballotDeadline, 'it is written by the ballot deadline'),
                () => {
                  const m = managersOf(held, e.authority, r.stamp, 'ceb');
                  if (!m || !m.officers.includes(r.author))
                    return {
                      pending: `${r.author} is not held as a ceb officer of ${e.authority}`,
                    };
                  return ok(
                    b.submitterSigned === m.threshold > 1,
                    'its submitter signs exactly when the ceb threshold is above 1',
                  );
                },
              );
            }),
        );
      },
    ),

  // An authority's intake policy (track 3, upstream's `AuthorityIntakePolicy`): by a `vrg` officer
  // at a threshold of 1, of its authority, each revision one more than the one it supersedes.
  [key(INTAKE_POLICY)]: (r, held) =>
    shaped(r, ['authority', 'revision', 'restBridgeUrl', 'reassociationMode'], () => {
      const b = r.body as IntakePolicyBody;
      const before = targets(r, 'supersedes');
      return all(
        () => ok(text(b.authority), 'it names its authority'),
        () => ok(int(b.revision) && b.revision >= 1, 'its revision is a whole number from 1'),
        () =>
          ok(
            b.restBridgeUrl === '' || validBridgeUrl(b.restBridgeUrl),
            'its bridge URL is none or a public https URL',
          ),
        () =>
          ok(REASSOCIATION_MODES.includes(b.reassociationMode), 'its mode is manual or automatic'),
        () => ok(r.entity === intakePolicyEntity(b.authority), "an intake policy's entity"),
        () =>
          ok(
            before.length <= 1 && r.refs.length === 1 + before.length,
            'it names its authority and at most the revision it supersedes',
          ),
        () => {
          if (before.length === 0) return ok(b.revision === 1, 'a first revision supersedes none');
          const t = held.get(before[0]!);
          if (!t) return awaits(before[0]!);
          return ok(
            t.concept === key(INTAKE_POLICY) &&
              (t.body as IntakePolicyBody).authority === b.authority &&
              (t.body as IntakePolicyBody).revision === b.revision - 1,
            'it supersedes the revision before it',
          );
        },
        () =>
          namedOf(r, held, key(AUTHORITY), { id: b.authority }, () => {
            const m = managersOf(held, b.authority, r.stamp, 'vrg');
            if (!m || !m.officers.includes(r.author))
              return { pending: `${r.author} is not held as a vrg officer of ${b.authority}` };
            // Above a threshold of 1 a change is a proposal others co-sign, not yet served.
            return ok(m.threshold === 1, 'a vrg officer alone writes it at a threshold of 1');
          }),
      );
    }),

  // A user's key for receiving sealed envelopes (track 3, upstream's `UserEncryptionKey`): the
  // user's own, superseding at most their key before it.
  [key(USER_ENCRYPTION_KEY)]: (r, held) =>
    shaped(r, ['user', 'alg', 'key'], () => {
      const b = r.body as EncryptionKeyBody;
      const before = targets(r, 'supersedes');
      return all(
        () => ok(text(b.user) && r.author === b.user, 'a user publishes its own key'),
        () => ok(b.alg === ENCRYPTION_KEY_ALG, `its algorithm is ${ENCRYPTION_KEY_ALG}`),
        () => ok(typeof b.key === 'string' && HASH.test(b.key), 'its key is 32 bytes of hex'),
        () => ok(r.entity === encryptionKeyEntity(b.user, b.key), "a key's entity"),
        () =>
          ok(
            before.length <= 1 && r.refs.length === 1 + before.length,
            'it names its user and at most the key it supersedes',
          ),
        () => {
          if (before.length === 0) return 'valid';
          const t = held.get(before[0]!);
          if (!t) return awaits(before[0]!);
          return ok(
            t.concept === key(USER_ENCRYPTION_KEY) && (t.body as EncryptionKeyBody).user === b.user,
            'it supersedes a key of the same user',
          );
        },
        () => namedOf(r, held, key(USER), { id: b.user }, () => 'valid'),
      );
    }),

  // To whom a selective answer may be disclosed (track 3, upstream's `ElectionDisclosurePolicy`).
  // As upstream, it need not name a question the election asks: `registration-policy` reports one
  // that does not.
  [key(DISCLOSURE_POLICY)]: (r, held) =>
    shaped(r, ['election', 'fieldName', 'audience'], () => {
      const b = r.body as DisclosureBody;
      return all(
        () => ok(typeof b.fieldName === 'string' && FIELD_NAME.test(b.fieldName), 'its name'),
        () => ok(AUDIENCES.includes(b.audience), 'its audience is district or everyone'),
        () => ok(r.refs.length === 1, 'it names only its election'),
        () =>
          ofProposal(r, held, (p) =>
            ok(r.entity === disclosureEntity(p.entity, b.fieldName), "a disclosure's entity"),
          ),
      );
    }),

  // Whether a device must attest to associate (track 3, upstream's `ElectionAttestationPolicy`):
  // one per election, each superseding at most one before it of the same election.
  [key(ATTESTATION_POLICY)]: (r, held) =>
    shaped(r, ['election', 'attestationRequired'], () => {
      const b = r.body as AttestationBody;
      const before = targets(r, 'supersedes');
      return all(
        () => ok(typeof b.attestationRequired === 'boolean', 'it is required or not'),
        () =>
          ok(
            before.length <= 1 && r.refs.length === 1 + before.length,
            'it names its election and at most one requirement it supersedes',
          ),
        () =>
          ofProposal(r, held, (p) =>
            all(
              () => ok(r.entity === attestationEntity(p.entity), "a requirement's entity"),
              () => {
                if (before.length === 0) return 'valid';
                const t = held.get(before[0]!);
                if (!t) return awaits(before[0]!);
                return ok(
                  t.concept === key(ATTESTATION_POLICY) && t.entity === r.entity,
                  "it supersedes its election's requirement",
                );
              },
            ),
          ),
      );
    }),

  // A record removed (ADR-0001 decision 3): it stays, and views leave it out. Only an election's
  // registration policy is retracted so far, by an officer who may write that election's policy.
  [key(RETRACTION)]: (r, held) =>
    shaped(r, [], () =>
      all(
        () => ok(r.refs.length === 1, 'it names only what it retracts'),
        () =>
          named(r, 'retracts', held, (t) =>
            t.concept === key(ATTESTATION_CHALLENGE)
              ? challengeRetraction(r, t, held)
              : t.concept === key(ASSOCIATION)
                ? associationRetraction(r, t, held)
                : t.concept === key(AUTHORITY_PEER) || t.concept === key(POLLING_DEVICE)
                  ? configRetraction(r, t, held)
                  : t.concept === key(USER_KEY)
                    ? keyRevocation(r, t)
                    : all(
                        () =>
                          ok(
                            RETRACTABLE.includes(t.concept),
                            `no engine retracts ${t.concept} yet`,
                          ),
                        () => ok(r.entity === retractionEntity(t), "a retraction's entity"),
                        () =>
                          ok(
                            (t.body as { election?: unknown }).election !== undefined,
                            'it retracts a policy of an election',
                          ),
                        () => ofProposal(t, held, () => manages(r, held, t)),
                      ),
          ),
      ),
    ),

  // An election proposal (plan 2.2): by an officer of its authority who holds `mel`, of the
  // authority it names, with upstream's election rules. Co-signatures come with `task-sign`.
  [key(ELECTION_PROPOSAL)]: (r, held) =>
    shaped(r, PROPOSAL_FIELDS, () => {
      const b = r.body as ElectionProposalBody;
      let bad: string | null;
      try {
        bad = proposalRefusal(b);
      } catch {
        bad = 'its body is not an election proposal';
      }
      return all(
        () => ok(bad === null, bad ?? ''),
        () => ok(text(b.authority), 'it names its authority'),
        () => ok(r.entity === proposalEntity(b.authority, b.election), "a proposal's entity"),
        () => ok(r.refs.length === 1, 'it names only its authority'),
        () =>
          namedOf(r, held, key(AUTHORITY), { id: b.authority }, () => {
            const m = managersOf(held, b.authority, r.stamp);
            // An officer's record may arrive after the proposal it signs, so its absence waits.
            if (!m || !m.officers.includes(r.author))
              return {
                pending: `${r.author} is not held as a manager of ${b.authority}'s elections`,
              };
            return 'valid';
          }),
      );
    }),
  // Whether a proposal's root is the sealed result's is read where it is counted (`certify.ts`):
  // a proposal may arrive before the result seal, and is never counted unless the roots agree.
  [key(CERTIFICATION_PROPOSAL)]: (r, held) =>
    shaped(r, ['election', 'root', 'outcome', 'statement'], () => {
      const b = r.body as ProposalBody;
      return election(held, b.election, (e, id) =>
        all(
          () => officer(e, r),
          () => ok(typeof b.root === 'string' && HASH.test(b.root), 'it names a tally root'),
          () =>
            ok(
              b.outcome === 'positive' || b.outcome === 'negative',
              'its outcome is positive or negative',
            ),
          () =>
            ok(
              typeof b.statement === 'string' && b.statement.length <= STATEMENT_MAX,
              `its statement is at most ${STATEMENT_MAX} characters`,
            ),
          () =>
            ok(
              r.entity === `${id}/certification/${r.author}/${r.stamp}`,
              "a proposal's entity is <election>/certification/<author>/<stamp>",
            ),
          () => ok(only(r, 'of', id), 'it names its election'),
        ),
      );
    }),

  [key(CERTIFICATION)]: (r, held) =>
    shaped(r, ['election'], () =>
      named(r, 'enacts', held, (p) => {
        if (p.concept !== key(CERTIFICATION_PROPOSAL))
          return refused('only a certification proposal can be co-signed');
        const id = (p.body as ProposalBody).election;
        return election(held, (r.body as CosignBody).election, (e) =>
          all(
            () => officer(e, r),
            () => ok((r.body as CosignBody).election === id, "it names its proposal's election"),
            () =>
              ok(
                r.entity === `${p.entity}/cosign/${r.author}`,
                "a co-sign's entity is <proposal>/cosign/<author>",
              ),
            () =>
              ok(
                json(r.refs) ===
                  json([
                    { role: 'of', target: id },
                    { role: 'enacts', target: p.id },
                  ]),
                'it names its election and its proposal',
              ),
          ),
        );
      }),
    ),
};

/** The concepts some engine validates today. Every other concept is refused. */
export const VALIDATED: readonly string[] = Object.keys(VALIDATORS);

/** Checks a record against what a holder holds. */
export function validate(r: Rec, held: PenLog, at: Doorway): Verdict {
  const undeclared = at.concepts.refusal(r);
  if (undeclared !== null) return refused(undeclared);
  if (at.directory === null) return refused(NO_NETWORK);
  if (
    at.awaitAuthors &&
    typeof (r as { sig?: unknown }).sig === 'string' &&
    !at.directory.get(r.author)
  )
    return { pending: `author ${r.author} is not held yet` };
  const unsigned = signatureRefusal(at.directory, r);
  if (unsigned !== null) return refused(unsigned);
  const v = VALIDATORS[r.concept];
  if (!v) return refused(`no engine validates ${r.concept} yet`);
  return v(r, held, at);
}
