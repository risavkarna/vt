/**
 * The registrant roster's records (track 3, upstream's `finalizeRegistrantApproval` and
 * `applyRegistrantLifecycle`, read at a8b3835): what an approval enacts and what the lifecycle
 * actions change.
 *
 * Approving a registration request enacts a `REGISTRANT` (its status and expiration) and a
 * `REGISTRANT_PUBLIC` (the public tier, which every officer may read without the intake key). The
 * private and selective tiers stay in the request's sealed envelope, which only the intake key
 * opens; the registrant binds the envelope by the request it enacts. A lifecycle action (renew,
 * reinstate, suspend, revoke) is a new `REGISTRANT` that supersedes the latest one, so the roster
 * reads the head of a chain and nothing is overwritten.
 *
 * @module
 */

import { targets, type PenLog, type Rec } from '@cosys/meta';

import { ASSOCIATION, REGISTRANT, REGISTRANT_PUBLIC, RETRACTION, key } from '../concepts';
import { userIdOf } from '../governance/found';
import { canonicalJson, record, sha256 } from '../records';
import type {
  AssociationDecisionBody,
  AssociationRequestBody,
  CeremonyDecisionBody,
  CeremonyRequestBody,
  Tiers,
} from './ceremony';

/** Upstream's `RegistrantStatus`: active, suspended, revoked. */
export type RegistrantStatus = 'a' | 's' | 'r';
export const REGISTRANT_STATUSES: readonly RegistrantStatus[] = ['a', 's', 'r'];

/** Upstream's `LIFECYCLE_ACTIONS`: what each action sets. `renew` sets an expiration only. */
export const LIFECYCLE: Readonly<Record<string, RegistrantStatus | null>> = {
  renew: null,
  reinstate: 'a',
  suspend: 's',
  revoke: 'r',
};
export type LifecycleAction = keyof typeof LIFECYCLE;

/** Upstream's `availableLifecycleActions`: renew always, and every other action that moves. */
export const actionsFor = (status: RegistrantStatus): string[] =>
  Object.entries(LIFECYCLE)
    .filter(([, to]) => to !== status)
    .map(([action]) => action);

/** Upstream's `DEFAULT_REGISTRANT_VALIDITY_DAYS`, with no validity policy for the election. */
export const REGISTRANT_VALIDITY_DAYS = 365;
const DAY_MS = 86_400_000;

export const expirationFrom = (at: number): string =>
  new Date(at + REGISTRANT_VALIDITY_DAYS * DAY_MS).toISOString();

export interface RegistrantBody {
  readonly registrant: string;
  readonly status: RegistrantStatus;
  /** An ISO-8601 instant, in UTC. */
  readonly expiration: string;
  /**
   * The digests of the three tiers (law A5, upstream's three CIDs): SHA-256 hex of the public
   * tier's record body and of the selective and private details, as canonical JSON. The officer's
   * signature on the registrant covers them, so a change to any tier breaks it.
   */
  readonly tiers: TierDigests;
}

export interface TierDigests {
  readonly public: string;
  readonly selective: string;
  readonly private: string;
}

/** The public tier: upstream's `RegistrantPublic` less its cid. Absent fields are left out. */
export interface RegistrantPublicBody {
  readonly registrant: string;
  readonly lastName?: string;
  readonly firstName?: string;
  readonly district?: string;
  readonly extraFields: Readonly<Record<string, unknown>>;
}

/** The public tier's record body for a registrant, as the voter's envelope gave the tier. */
export function publicBodyOf(registrant: string, pub: Tiers['public']): RegistrantPublicBody {
  const text = (k: string): Record<string, string> =>
    typeof pub[k] === 'string' ? { [k]: pub[k] } : {};
  const extra = pub.extraFields;
  return {
    registrant,
    ...text('lastName'),
    ...text('firstName'),
    ...text('district'),
    extraFields:
      extra !== null && typeof extra === 'object' ? (extra as Record<string, unknown>) : {},
  };
}

/** The digest of one tier: SHA-256 hex over its canonical JSON. */
export const tierDigest = (tier: unknown): string => sha256(canonicalJson(tier));

/** The digests a registrant binds for the tiers the voter's envelope carries. */
export const tierDigests = (registrant: string, tiers: Tiers): TierDigests => ({
  public: tierDigest(publicBodyOf(registrant, tiers.public)),
  selective: tierDigest(tiers.selectiveDetails),
  private: tierDigest(tiers.privateDetails),
});

export const registrantEntity = (requestEntity: string): string => `${requestEntity}/registrant`;
export const publicEntity = (registrantEntity: string): string => `${registrantEntity}/public`;

/** The registrant an approval enacts. */
export const enactRegistrant = (
  officer: string,
  request: Rec<CeremonyRequestBody>,
  decision: Rec<CeremonyDecisionBody>,
  at: number,
  tiers: Tiers,
): Rec<RegistrantBody> =>
  record({
    concept: key(REGISTRANT),
    author: officer,
    stamp: at,
    entity: registrantEntity(request.entity),
    refs: [{ role: 'enacts', target: decision.id }],
    body: {
      registrant: request.body.registrant,
      status: 'a',
      expiration: expirationFrom(at),
      tiers: tierDigests(request.body.registrant, tiers),
    },
  });

/** The public tier of an enacted registrant, as the voter's envelope gave it. */
export const registrantPublic = (
  officer: string,
  registrant: Rec<RegistrantBody>,
  pub: Tiers['public'],
  at: number,
): Rec<RegistrantPublicBody> =>
  record({
    concept: key(REGISTRANT_PUBLIC),
    author: officer,
    stamp: at,
    entity: publicEntity(registrant.entity),
    refs: [{ role: 'of', target: registrant.id }],
    body: publicBodyOf(registrant.body.registrant, pub),
  });

/** A lifecycle action: the registrant again, superseding `prior`, under the same decision. */
export const lifecycle = (
  officer: string,
  prior: Rec<RegistrantBody>,
  change: { readonly status: RegistrantStatus; readonly expiration: string },
  at: number,
): Rec<RegistrantBody> =>
  record({
    concept: key(REGISTRANT),
    author: officer,
    stamp: at,
    entity: prior.entity,
    refs: [
      ...prior.refs.filter((x) => x.role === 'enacts'),
      { role: 'supersedes', target: prior.id },
    ],
    body: { registrant: prior.body.registrant, ...change, tiers: prior.body.tiers },
  });

/** Every registrant chain's head in the log, by registrant id. */
export function registrantsOf(log: PenLog): Map<string, Rec<RegistrantBody>> {
  const all = log.ofConcept(key(REGISTRANT)) as Rec<RegistrantBody>[];
  const superseded = new Set(all.flatMap((r) => targets(r, 'supersedes')));
  const heads = new Map<string, Rec<RegistrantBody>>();
  for (const r of all)
    if (!superseded.has(r.id)) {
      const prior = heads.get(r.body.registrant);
      if (!prior || prior.stamp < r.stamp) heads.set(r.body.registrant, r);
    }
  return heads;
}

/** The public tier of a registrant, if the log holds it: the one of any record of its chain. */
export function publicOf(
  log: PenLog,
  registrant: Rec<RegistrantBody>,
): Rec<RegistrantPublicBody> | undefined {
  const chain = new Set(
    log
      .ofConcept(key(REGISTRANT))
      .filter((r) => r.entity === registrant.entity)
      .map((r) => r.id),
  );
  return log
    .ofConcept(key(REGISTRANT_PUBLIC))
    .find((r) => targets(r, 'of').some((t) => chain.has(t))) as
    Rec<RegistrantPublicBody> | undefined;
}

/**
 * A device's key associated with a registrant (upstream's `Association`), enacted by an officer's
 * `a` step on the device's association request once its attestation passed. A retraction removes
 * it. It expires as a registrant does, with no validity policy.
 */
export interface AssociationBody {
  readonly registrant: string;
  readonly deviceKey: string;
  readonly expiration: string;
}

export const associationRecordEntity = (associationRequestEntity: string): string =>
  `${associationRequestEntity}/associated`;

export const associate = (
  officer: string,
  request: Rec<{ readonly deviceKey: string }>,
  step: Rec<AssociationDecisionBody>,
  at: number,
  /** The registrant, for a re-association whose request does not name one. */
  registrant = (request.body as Partial<AssociationRequestBody>).registrant ?? '',
  /** The registrant's associations this one retires (a re-association). */
  supersedes: readonly Rec[] = [],
): Rec<AssociationBody> =>
  record({
    concept: key(ASSOCIATION),
    author: officer,
    stamp: at,
    entity: associationRecordEntity(request.entity),
    refs: [
      { role: 'of', target: request.id },
      { role: 'enacts', target: step.id },
      ...supersedes.map((x) => ({ role: 'supersedes', target: x.id })),
    ],
    body: {
      registrant,
      deviceKey: request.body.deviceKey,
      expiration: expirationFrom(at),
    },
  });

/** The live associations of one state of a log, and the same ones by their registrant. */
interface LiveIndex {
  readonly associations: number;
  readonly retractions: number;
  readonly live: readonly Rec<AssociationBody>[];
  readonly byRegistrant: ReadonlyMap<string, readonly Rec<AssociationBody>[]>;
}

/**
 * The index of each log's associations, by the log's own array of them (`PenLog.ofConcept`). A log
 * only ever gains records, so the array and the two counts name what the index was built from, and
 * a vote block or a consent changes none of them.
 */
const indexes = new WeakMap<readonly Rec[], LiveIndex>();

function liveIndex(log: PenLog): LiveIndex {
  const associations = log.ofConcept(key(ASSOCIATION));
  const retractions = log.ofConcept(key(RETRACTION));
  const had = indexes.get(associations);
  if (
    had?.associations === associations.length &&
    had.retractions === retractions.length &&
    associations.length > 0
  )
    return had;
  const gone = new Set([
    ...retractions.flatMap((r) => targets(r, 'retracts')),
    ...associations.flatMap((r) => targets(r, 'supersedes')),
  ]);
  const live = associations.filter((r) => !gone.has(r.id)) as Rec<AssociationBody>[];
  const byRegistrant = new Map<string, Rec<AssociationBody>[]>();
  for (const a of live) {
    const of = byRegistrant.get(a.body.registrant);
    if (of) of.push(a);
    else byRegistrant.set(a.body.registrant, [a]);
  }
  const index = {
    associations: associations.length,
    retractions: retractions.length,
    live,
    byRegistrant,
  };
  indexes.set(associations, index);
  return index;
}

/**
 * The associations no retraction has removed and no re-association has superseded. The array is
 * shared, and stays the same one until the log gains an association or a retraction.
 */
export const liveAssociations = (log: PenLog): readonly Rec<AssociationBody>[] =>
  liveIndex(log).live;

/** One registrant's live associations, without a pass over everyone's. */
export const liveAssociationsOf = (
  log: PenLog,
  registrant: string,
): readonly Rec<AssociationBody>[] => liveIndex(log).byRegistrant.get(registrant) ?? [];

/** The users each registrant's devices sign as, by the log's own array of associations and its size. */
const everDevices = new WeakMap<
  readonly Rec[],
  { readonly size: number; readonly of: ReadonlyMap<string, ReadonlySet<string>> }
>();

/**
 * Whether an association held, removed since or not, names `author` as a device of `registrant`.
 * Every vote a door checks asks this, so it is read from an index that only an association changes.
 */
export function everDeviceOf(log: PenLog, registrant: string, author: string): boolean {
  const associations = log.ofConcept(key(ASSOCIATION)) as readonly Rec<AssociationBody>[];
  let index = everDevices.get(associations);
  if (index?.size !== associations.length) {
    const of = new Map<string, Set<string>>();
    for (const { body } of associations) {
      const users = of.get(body.registrant) ?? new Set<string>();
      of.set(body.registrant, users.add(userIdOf(body.deviceKey)));
    }
    index = { size: associations.length, of };
    everDevices.set(associations, index);
  }
  return index.of.get(registrant)?.has(author) ?? false;
}

/**
 * Upstream's device retirement: a re-association retired this device key, superseding an
 * association of it, and no live association holds the key since.
 */
export function retired(log: PenLog, deviceKey: string): boolean {
  const superseded = new Set(
    log.ofConcept(key(ASSOCIATION)).flatMap((r) => targets(r, 'supersedes')),
  );
  const was = log
    .ofConcept(key(ASSOCIATION))
    .some((r) => superseded.has(r.id) && (r.body as AssociationBody).deviceKey === deviceKey);
  return was && !liveAssociations(log).some((r) => r.body.deviceKey === deviceKey);
}
