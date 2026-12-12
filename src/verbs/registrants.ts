/**
 * The officer's registrant verbs (track 3): `registrants`, `registrant`, `set-registrant-status`,
 * `associations`, `attestation-challenges` and `remove-attestation-challenge`, in upstream's
 * arguments, refusal codes and answers (`vote-cli` `verbs/officer/registrant-verbs.ts`, read at
 * a8b3835).
 *
 * The roster is the head of each registrant's chain (`election/registrant.ts`). A lifecycle action
 * is a new registrant record that supersedes the head; removing a challenge is a retraction of it.
 * The private and selective tiers are read from the request's envelope with this peer's intake key
 * and go only to a 0600 file, as upstream's do.
 *
 * @module
 */

import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { performance } from 'node:perf_hooks';

import { targets, type PenLog, type Rec } from '@cosys/meta';

import {
  ASSOCIATION,
  ATTESTATION_CHALLENGE,
  REGISTRATION_DECISION,
  RETRACTION,
  key,
} from '../concepts';
import type { Answer } from '../ctl/protocol';
import type { Peer, Registry } from '../daemon/peer';
import type { ChallengeBody, CeremonyRequestBody } from '../election/ceremony';
import { commit, disclose, saltedWith } from '../election/disclosure';
import { policyOf, retract } from '../election/policy';
import { isReassociation } from '../election/reassociation';
import {
  LIFECYCLE,
  REGISTRANT_STATUSES,
  actionsFor,
  lifecycle,
  liveAssociations,
  publicOf,
  registrantsOf,
  type RegistrantBody,
  type RegistrantStatus,
} from '../election/registrant';
import { userIdOf } from '../governance/found';
import { IntakeKeys } from '../intake-keys';
import { SecretFileRefused, writeSecret } from '../secret-files';
import {
  intakeParty,
  intakeSecret,
  pickIntake,
  requireAuthority,
  requireNetwork,
  resolve,
  write,
} from './intake';
import { notify, requestsOf, tiersOf } from './intake-ceremony';
import { networkVerbError, verbRefusal } from './refusals';

const APPROVAL = ['tokenFile', 'approvalToken'];
const ID = /^[A-Za-z0-9._:-]{8,128}$/;
const CURSOR = /^[A-Za-z0-9._:=+/-]{1,512}$/;
const ISO = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z?)?$/;
const NONCE = /^[A-Za-z0-9._:+/=-]{8,256}$/;
/** Upstream's roster page size. */
export const ROSTER_PAGE = 25;

const ms = (began: number): number => Math.round(performance.now() - began);

/** Upstream's `base`: the allowed arguments, the party, the network and the authority. */
function base(peer: Peer, args: Answer, allowed: readonly string[]): Answer {
  const a = pickIntake(args, ['network', 'authority', ...allowed]);
  intakeParty(peer);
  requireNetwork(a);
  requireAuthority(a);
  return a;
}

function idArg(a: Answer, name: string): string {
  const v = a[name];
  if (typeof v !== 'string' || !ID.test(v)) throw verbRefusal(`${name}-required`);
  return v;
}

/** The request a registrant chain enacts, through its decision. */
function requestOf(all: PenLog, r: Rec<RegistrantBody>): Rec<CeremonyRequestBody> | undefined {
  const decision = all.get(targets(r, 'enacts')[0] ?? '');
  if (decision?.concept !== key(REGISTRATION_DECISION)) return undefined;
  return all.get(targets(decision, 'decides')[0] ?? '') as Rec<CeremonyRequestBody> | undefined;
}

/** The authority's registrants, by id, in upstream's order (the id, ascending). */
function rosterOf(all: PenLog, authority: string): Rec<RegistrantBody>[] {
  const mine = new Set(requestsOf(all, authority).map((r) => r.id));
  return [...registrantsOf(all).values()]
    .filter((r) => mine.has(requestOf(all, r)?.id ?? ''))
    .sort((a, b) => (a.body.registrant < b.body.registrant ? -1 : 1));
}

/** Any registrant held, whatever its authority, as upstream's `getRegistrant` reads it. */
const registrantNamed = (all: PenLog, id: string): Rec<RegistrantBody> | undefined =>
  registrantsOf(all).get(id);

async function registrants(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const a = base(peer, args, ['status', 'cursor']);
  if (a.status !== undefined && !REGISTRANT_STATUSES.includes(a.status as RegistrantStatus))
    throw verbRefusal('status-invalid');
  if (a.cursor !== undefined && (typeof a.cursor !== 'string' || !CURSOR.test(a.cursor)))
    throw verbRefusal('cursor-invalid');
  const { all, authority } = await resolve(peer, String(a.network), String(a.authority));
  const cursor = typeof a.cursor === 'string' ? a.cursor : undefined;
  const matching = rosterOf(all, authority).filter(
    (r) => a.status === undefined || r.body.status === a.status,
  );
  const page = matching
    .filter((r) => cursor === undefined || r.body.registrant > cursor)
    .slice(0, ROSTER_PAGE);
  return {
    rows: page.map((r) => {
      const pub = publicOf(all, r)?.body;
      return {
        registrantId: r.body.registrant,
        status: r.body.status,
        expiration: r.body.expiration,
        firstName: pub?.firstName ?? null,
        lastName: pub?.lastName ?? null,
        district: pub?.district ?? null,
      };
    }),
    nextCursor: page.length === ROSTER_PAGE ? page[page.length - 1]!.body.registrant : null,
    total: cursor === undefined ? matching.length : null,
    ms: ms(began),
  };
}

async function registrant(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const a = base(peer, args, ['registrant', 'tier', 'outFile']);
  const id = idArg(a, 'registrant');
  const tier = a.tier;
  if (tier !== undefined && tier !== 'public' && tier !== 'selective' && tier !== 'private')
    throw verbRefusal('tier-invalid');
  const sealed = tier === 'private' || tier === 'selective';
  if (sealed && typeof a.outFile !== 'string') throw verbRefusal('out-file-required');
  if (!sealed && a.outFile !== undefined) throw verbRefusal('bad-arg');
  const { all } = await resolve(peer, String(a.network), String(a.authority));
  const head = registrantNamed(all, id);
  if (!head) throw verbRefusal('registrant-unknown');
  const out: Record<string, unknown> = {
    registrantId: id,
    status: head.body.status,
    expiration: head.body.expiration,
    actions: actionsFor(head.body.status),
  };
  if (tier === 'public') {
    const pub = publicOf(all, head);
    out.public = pub
      ? {
          cid: pub.id,
          registrantId: id,
          ...(pub.body.lastName === undefined ? {} : { lastName: pub.body.lastName }),
          ...(pub.body.firstName === undefined ? {} : { firstName: pub.body.firstName }),
          ...(pub.body.district === undefined ? {} : { district: pub.body.district }),
          extraFields: pub.body.extraFields,
        }
      : null;
  } else if (sealed) {
    const req = requestOf(all, head);
    const tiers = req ? tiersOf(new IntakeKeys(peer.vault.dir), req) : null;
    const details = tiers
      ? tier === 'private'
        ? tiers.privateDetails
        : tiers.selectiveDetails
      : [];
    // Upstream holds no selective record for a registrant who gave no selective field.
    const present = tiers !== null && (tier === 'private' || details.length > 0);
    const text = JSON.stringify(
      present ? { registrantId: id, expiration: head.body.expiration, details } : null,
    );
    try {
      writeSecret(String(a.outFile), text);
    } catch (e) {
      if (e instanceof SecretFileRefused) throw networkVerbError(e.code);
      throw e;
    }
    out.outFile = a.outFile;
    out.present = present;
    // The access trail names the private fields opened; a selective read records nothing.
    const names = tier === 'private' && present ? details.map((d) => d.name) : [];
    out.fieldsRecorded = names.length;
    if (names.length > 0) recordAccess(peer, id, names);
  }
  out.ms = ms(began);
  return out;
}

/**
 * The access trail of a private read: a line appended to the officer peer's own `access.log`.
 * Upstream records it under the officer's identity with no approval prompt; a vt signature needs
 * the token, which a read does not take, so the trail stays on the officer's peer, unsigned and
 * append-only (deviation X8). It names fields, never their values.
 */
const accessLog = (peer: Peer): string => join(dirname(peer.secretsDir), 'access.log');

function recordAccess(peer: Peer, registrantId: string, fields: readonly string[]): void {
  const viewer = userIdOf(peer.vault.publicKey() ?? '');
  appendFileSync(
    accessLog(peer),
    `${JSON.stringify({ registrantId, viewer, fields, at: Date.now() })}\n`,
    { mode: 0o600 },
  );
}

async function setRegistrantStatus(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const a = base(peer, args, ['registrant', 'action', 'expiration', ...APPROVAL]);
  const id = idArg(a, 'registrant');
  if (typeof a.action !== 'string' || !(a.action in LIFECYCLE)) throw verbRefusal('action-invalid');
  const action = a.action;
  if (action === 'renew' && (typeof a.expiration !== 'string' || !ISO.test(a.expiration)))
    throw verbRefusal('expiration-required');
  if (action !== 'renew' && a.expiration !== undefined) throw verbRefusal('bad-arg');
  const secret = intakeSecret(peer, a);
  try {
    const { all } = await resolve(peer, String(a.network), String(a.authority));
    const head = registrantNamed(all, id);
    if (!head) throw verbRefusal('registrant-unknown');
    const to = LIFECYCLE[action] ?? null;
    if (to === head.body.status) throw verbRefusal('no-op-transition');
    const expiration =
      action === 'renew' ? new Date(String(a.expiration)).toISOString() : head.body.expiration;
    const me = userIdOf(peer.vault.publicKey() ?? '');
    const signed = await write(peer, all, me, secret, [
      lifecycle(me, head, { status: to ?? head.body.status, expiration }, Date.now()),
    ]);
    await tellVoter(peer, String(a.network), all, id, signed);
    const next = signed[0] as Rec<RegistrantBody> | undefined;
    return {
      registrantId: id,
      action,
      status: next?.body.status ?? null,
      expiration: next?.body.expiration ?? null,
      ms: ms(began),
    };
  } finally {
    secret.fill(0);
  }
}

async function associations(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const a = base(peer, args, ['registrant']);
  const id = idArg(a, 'registrant');
  const { all } = await resolve(peer, String(a.network), String(a.authority));
  // An association is enacted only by an attestation that passed, so its verdict is `pass`.
  return {
    associations: liveAssociations(all)
      .filter((r) => r.body.registrant === id)
      .map((r) => ({ deviceKey8: r.body.deviceKey.slice(-8), verdict: 'pass' })),
    ms: ms(began),
  };
}

async function removeAssociation(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const a = base(peer, args, ['registrant', 'device', ...APPROVAL]);
  const id = idArg(a, 'registrant');
  if (typeof a.device !== 'string' || !/^[A-Za-z0-9]{8}$/.test(a.device))
    throw verbRefusal('device-required');
  const tail = a.device;
  const secret = intakeSecret(peer, a);
  try {
    const network = String(a.network);
    const { all } = await resolve(peer, network, String(a.authority));
    const hits = liveAssociations(all).filter(
      (r) => r.body.registrant === id && r.body.deviceKey.slice(-8) === tail,
    );
    if (hits.length === 0) throw verbRefusal('device-unknown');
    if (hits.length > 1) throw verbRefusal('device-ambiguous');
    const me = userIdOf(peer.vault.publicKey() ?? '');
    const signed = await write(peer, all, me, secret, [retract(me, hits[0]!, Date.now())]);
    await tellVoter(peer, network, all, id, signed);
    return { registrantId: id, removed: tail, ms: ms(began) };
  } finally {
    secret.fill(0);
  }
}

/** Hands the registrant's voter what changed about them, as the ceremony's notices go. */
async function tellVoter(
  peer: Peer,
  network: string,
  all: PenLog,
  registrantId: string,
  signed: readonly Rec[],
): Promise<void> {
  const head = registrantsOf(all).get(registrantId);
  const voter = head && requestOf(all, head)?.author;
  if (voter) await notify(peer, network, voter, signed);
}

/** The challenges no retraction removed and no association consumed, by nonce. */
export function challengesOf(
  all: PenLog,
): { r: Rec<ChallengeBody>; request: string; registrantId: string }[] {
  const retracted = new Set(
    all
      .records()
      .filter((r) => r.concept === key(RETRACTION))
      .flatMap((r) => targets(r, 'retracts')),
  );
  // Upstream's associate consumes the challenge it answered.
  const associated = new Set(
    all
      .records()
      .filter((r) => r.concept === key(ASSOCIATION))
      .flatMap((r) => targets(r, 'of')),
  );
  return (
    (all.records().filter((r) => r.concept === key(ATTESTATION_CHALLENGE)) as Rec<ChallengeBody>[])
      .filter((c) => !retracted.has(c.id))
      .map((c) => {
        const step = all.get(targets(c, 'of')[0] ?? '');
        const q = step && all.get(targets(step, 'decides')[0] ?? '');
        return {
          r: c,
          request: q?.id ?? '',
          // A re-association names its registrant on the officer's step, not on the request.
          registrantId: String(
            (q?.body as { registrant?: unknown })?.registrant ??
              (step?.body as { registrant?: unknown })?.registrant,
          ),
        };
      })
      // A re-association's association leaves its challenge listed, as upstream's does.
      .filter((c) => !associated.has(c.request) || isReassociation(all.get(c.request)!))
      .sort((x, y) => (x.r.body.nonce < y.r.body.nonce ? -1 : 1))
  );
}

async function attestationChallenges(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const a = base(peer, args, ['registrant']);
  const id = a.registrant === undefined ? undefined : idArg(a, 'registrant');
  const { all } = await resolve(peer, String(a.network), String(a.authority));
  return {
    challenges: challengesOf(all)
      .filter((c) => id === undefined || c.registrantId === id)
      .map((c) => ({ nonce: c.r.body.nonce, registrantId: c.registrantId })),
    ms: ms(began),
  };
}

async function removeAttestationChallenge(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const a = base(peer, args, ['nonce', ...APPROVAL]);
  if (typeof a.nonce !== 'string' || !NONCE.test(a.nonce)) throw verbRefusal('nonce-required');
  const nonce = a.nonce;
  const secret = intakeSecret(peer, a);
  try {
    const { all } = await resolve(peer, String(a.network), String(a.authority));
    const hit = challengesOf(all).find((c) => c.r.body.nonce === nonce);
    if (!hit) throw verbRefusal('challenge-unknown');
    const me = userIdOf(peer.vault.publicKey() ?? '');
    await write(peer, all, me, secret, [retract(me, hit.r, Date.now())]);
    return { removed: nonce, ms: ms(began) };
  } finally {
    secret.fill(0);
  }
}

const ELECTION_ID = /^[A-Za-z0-9._-]{1,128}$/;

/**
 * Upstream's `disclosure-preview`: what a registrant's selective tier discloses to an audience
 * under an election's disclosure policies, written to a 0600 file. A registrant with no selective
 * tier discloses nothing (`null`, as upstream's missing row).
 */
async function disclosurePreview(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const a = base(peer, args, ['registrant', 'election', 'audience', 'outFile']);
  const id = idArg(a, 'registrant');
  if (typeof a.election !== 'string' || !ELECTION_ID.test(a.election))
    throw verbRefusal('election-required');
  const election = a.election;
  if (a.audience !== 'district' && a.audience !== 'everyone') throw verbRefusal('audience-invalid');
  const audience = a.audience;
  if (typeof a.outFile !== 'string') throw verbRefusal('out-file-required');
  const { all } = await resolve(peer, String(a.network), String(a.authority));
  const head = registrantNamed(all, id);
  const req = head && requestOf(all, head);
  let shown: Record<string, unknown> | null = null;
  if (head && req) {
    const keys = new IntakeKeys(peer.vault.dir);
    const tiers = tiersOf(keys, req);
    const secret = keys.secretFor(req.body.sealedTo);
    try {
      // An unread tier never yields a partial disclosure (upstream's D-52).
      if (tiers === null || secret === null)
        shown = { cid: head.id, root: '', disclosed: [], hidden: [], access: 'not-a-recipient' };
      else if (tiers.selectiveDetails.length > 0) {
        const leaves = saltedWith(secret, id, tiers.selectiveDetails);
        const names = policyOf(all, election)
          .disclosures.filter((d) => d.body.audience === audience || d.body.audience === 'everyone')
          .map((d) => d.body.fieldName);
        shown = {
          cid: head.id,
          root: commit(leaves),
          ...disclose(leaves, names),
          access: 'opened',
        };
      }
    } finally {
      secret?.fill(0);
    }
  }
  try {
    writeSecret(a.outFile, JSON.stringify(shown));
  } catch (e) {
    if (e instanceof SecretFileRefused) throw networkVerbError(e.code);
    throw e;
  }
  return {
    registrantId: id,
    audience,
    disclosed: shown !== null,
    // Upstream counts the keys of what it disclosed.
    fields: shown === null ? 0 : Object.keys(shown).length,
    outFile: a.outFile,
    ms: ms(began),
  };
}

interface AccessLine {
  readonly registrantId: string;
  readonly viewer: string;
}

/**
 * `access-history`: a registrant's access trail, newest first. Upstream numbers each registrant's
 * events from 0; the trail here is this peer's `access.log`, so the numbering is the line's place
 * among that registrant's lines.
 */
async function accessHistory(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const a = base(peer, args, ['registrant']);
  const id = idArg(a, 'registrant');
  await resolve(peer, String(a.network), String(a.authority));
  const path = accessLog(peer);
  const lines = existsSync(path)
    ? readFileSync(path, 'utf8')
        .split('\n')
        .filter((l) => l !== '')
        .map((l) => JSON.parse(l) as AccessLine)
    : [];
  const events = lines
    .filter((l) => l.registrantId === id)
    .map((l, sequence) => ({ viewer8: l.viewer.slice(0, 8), sequence }))
    .reverse();
  return { events, ms: ms(began) };
}

export const REGISTRANT_VERBS: Registry = {
  'access-history': accessHistory,
  registrants,
  registrant,
  'set-registrant-status': setRegistrantStatus,
  associations,
  'remove-association': removeAssociation,
  'attestation-challenges': attestationChallenges,
  'remove-attestation-challenge': removeAttestationChallenge,
  'disclosure-preview': disclosurePreview,
};
