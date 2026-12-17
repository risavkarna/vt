/**
 * The officer's side of the registration ceremony (track 3): `peer-sync`, `registrations` and
 * `association-requests`, in upstream's arguments, refusal codes and answers (`vote-cli`
 * `peer-sync.ts`, `registrations.ts` and `read-verbs.ts`, read at a8b3835).
 *
 * Upstream's peer binding imports the requests staged on the authority's strand; vt's `peer-sync`
 * empties the officer party's courier mailbox, where voters deposit them (deviation X8), and takes
 * each record through the arrival door. The door's directory is the keys the officer holds and,
 * for a registration request, the key it carries: its author is that key's user id, so a voter the
 * officer has never seen can still be checked. A record whose prerequisites have not arrived waits
 * for the next sync, as a staged row waits upstream.
 *
 * Reads never copy a registrant's answers: rows carry ids, letters and instants only.
 *
 * @module
 */

import { isAbsolute } from 'node:path';
import { performance } from 'node:perf_hooks';

import { bytesToHex, randomBytes, sha256Hex } from '@cosys/crypto';

import { PenLog, targets, type Rec } from '@cosys/meta';

import {
  ASSOCIATION_DECISION,
  ASSOCIATION_REQUEST,
  ATTESTATION_ANSWER,
  ATTESTATION_CHALLENGE,
  REGISTRATION_DECISION,
  ELECTION_PROPOSAL,
  key,
} from '../concepts';
import type { Answer } from '../ctl/protocol';
import type { Peer, Registry } from '../daemon/peer';
import { Door } from '../door';
import {
  CHECKLIST_ITEMS,
  challenge,
  checklistGateMet,
  decideAssociation,
  decideRequest,
  isCeremonyRequest,
  openEnvelope,
  type AssociationDecisionBody,
  type AssociationRequestBody,
  type CeremonyDecisionBody,
  type CeremonyRequestBody,
  type ChecklistItem,
  type Envelope,
  type Tiers,
} from '../election/ceremony';
import {
  decideReassociation,
  UNRESOLVED,
  isReassociation,
  type ReassociationBody,
} from '../election/reassociation';
import {
  associate,
  enactRegistrant,
  liveAssociations,
  registrantPublic,
} from '../election/registrant';
import { policyOf } from '../election/policy';
import type { ElectionProposalBody } from '../election/setup';
import { userIdOf } from '../governance/found';
import { IntakeKeys } from '../intake-keys';
import { readPrivate } from '../secret-files';
import type { Verdict } from '../validation';
import {
  intakeParty,
  intakeRefusal,
  intakeSecret,
  intakeState,
  pickIntake,
  requireAuthority,
  requireNetwork,
  resolve,
  write,
} from './intake';
import { directoryOf } from './officer';
import { Refusal, verbRefusal } from './refusals';

type Body = Readonly<Record<string, unknown>>;

const APPROVAL = ['tokenFile', 'approvalToken'];
export const REGISTRATIONS_HARD_CAP = 500;
export const REGISTRATIONS_DEFAULT_PAGE_SIZE = 100;
const DIGITS = /^\d{1,4}$/;

const ms = (began: number): number => Math.round(performance.now() - began);
const bodyOf = (r: Rec): Body => (r.body ?? {}) as Body;

/** Records a sync could not take yet, kept for this peer's next sync. */
const waiting = new WeakMap<Peer, Rec[]>();

/** The election proposals of an authority, by record id. */
function proposalsOf(all: PenLog, authority: string): Map<string, Rec<ElectionProposalBody>> {
  const out = new Map<string, Rec<ElectionProposalBody>>();
  for (const r of all.records())
    if (r.concept === key(ELECTION_PROPOSAL) && bodyOf(r).authority === authority)
      out.set(r.id, r as Rec<ElectionProposalBody>);
  return out;
}

/** An authority's re-association requests, oldest first. */
export function reassociationsOf(all: PenLog, authority: string): Rec<ReassociationBody>[] {
  return all
    .records()
    .filter(isReassociation)
    .filter((r) => r.body.authority === authority)
    .sort((a, b) => a.stamp - b.stamp || (a.id < b.id ? -1 : 1));
}

/** The ceremony's registration requests to an authority's elections, oldest first. */
export function requestsOf(all: PenLog, authority: string): Rec<CeremonyRequestBody>[] {
  const proposals = proposalsOf(all, authority);
  return all
    .records()
    .filter(isCeremonyRequest)
    .filter((r) => targets(r, 'of').some((t) => proposals.has(t)))
    .sort((a, b) => a.stamp - b.stamp || (a.id < b.id ? -1 : 1));
}

/** The association requests of those registrations, oldest first. */
function associationRequestsOf(all: PenLog, authority: string): Rec<AssociationRequestBody>[] {
  const requests = new Set(requestsOf(all, authority).map((r) => r.id));
  return all
    .records()
    .filter(
      (r): r is Rec<AssociationRequestBody> =>
        r.concept === key(ASSOCIATION_REQUEST) && targets(r, 'of').some((t) => requests.has(t)),
    )
    .sort((a, b) => a.stamp - b.stamp || (a.id < b.id ? -1 : 1));
}

const latest = <R extends Rec>(rs: readonly R[]): R | undefined =>
  [...rs].sort((a, b) => b.stamp - a.stamp || (a.id < b.id ? 1 : -1))[0];

/** The decisions on a record, by role `decides`, of one concept. */
const decisionsOn = <B>(all: PenLog, concept: string, target: string): Rec<B>[] =>
  all
    .records()
    .filter((r): r is Rec<B> => r.concept === concept && targets(r, 'decides').includes(target));

/** A request's status: `p` until an officer decides it, then the latest decision's outcome. */
export const statusOf = (all: PenLog, req: Rec): 'p' | 'a' | 'r' =>
  latest(decisionsOn<CeremonyDecisionBody>(all, key(REGISTRATION_DECISION), req.id))?.body
    .outcome ?? 'p';

/** An association request's state: `p`, or its latest step, and when it was decided. */
export function associationStateOf(
  all: PenLog,
  q: Rec,
): { readonly status: 'p' | 'c' | 'a' | 'r'; readonly decidedAt: number | null; step?: Rec } {
  const step = latest(decisionsOn<AssociationDecisionBody>(all, key(ASSOCIATION_DECISION), q.id));
  if (!step) return { status: 'p', decidedAt: null };
  return {
    status: step.body.status,
    decidedAt: step.body.status === 'c' ? null : step.stamp,
    step,
  };
}

const countOf = (all: PenLog, concept: string, where: (r: Rec) => boolean = () => true): number =>
  all.records().filter((r) => r.concept === concept && where(r)).length;

/** Upstream's `Association` and `AssociationDecision` status `c` counts. */
const associations = (all: PenLog): number => liveAssociations(all).length;
const challenges = (all: PenLog): number =>
  countOf(all, key(ASSOCIATION_DECISION), (r) => bodyOf(r).status === 'c');

/** Upstream's `readAttestationRows`: the authority's elections with an attestation policy. */
function attestationRows(all: PenLog, authority: string): { elections: number; skipping: number } {
  const elections = new Set([...proposalsOf(all, authority).values()].map((p) => p.body.election));
  const heads = [...elections]
    .map((e) => policyOf(all, e).attestation)
    .filter((x) => x !== undefined);
  return {
    elections: heads.length,
    skipping: heads.filter((r) => !r.body.attestationRequired).length,
  };
}

/** Upstream's attestation posture: `token` on a daemon that accepts token attestations. */
export const attestationPosture = (peer: Peer): string =>
  peer.info.acceptTokenAttestations ? 'token' : peer.info.posture;

/** Hands the voter whose request it is what an officer wrote about it, in its mailbox. */
export async function notify(
  peer: Peer,
  network: string,
  voter: string,
  rs: readonly Rec[],
): Promise<void> {
  const party = peer.cadre.memberParty(network, voter);
  if (party === null) return;
  for (const r of rs) await peer.courier.deposit(party, r);
}

/** Whether the challenge of a `c` step has its answer. */
function answeredStep(all: PenLog, step: Rec): boolean {
  const c = all
    .records()
    .find((r) => r.concept === key(ATTESTATION_CHALLENGE) && targets(r, 'of')[0] === step.id);
  return (
    c !== undefined &&
    all
      .records()
      .some((r) => r.concept === key(ATTESTATION_ANSWER) && targets(r, 'answers')[0] === c.id)
  );
}

interface Signing {
  readonly me: string;
  readonly secret: Uint8Array | null;
  refused: number;
}

/**
 * The officer's steps a sync takes after its imports, as upstream's peer binding drives them: a
 * challenge for each association request whose registration is approved, and a verdict on each
 * answered challenge. Each signs; without the token it is counted and left for a later sync.
 */
async function steps(
  peer: Peer,
  network: string,
  authority: string,
  sign: Signing,
): Promise<{ tokenRefused: number; tokenAccepted: number }> {
  let tokenRefused = 0;
  let tokenAccepted = 0;
  const now = Date.now();
  const all = PenLog.of(await peer.storage.log());
  const requests = new Map(requestsOf(all, authority).map((r) => [r.id, r]));
  for (const q of associationRequestsOf(all, authority)) {
    const req = requests.get(targets(q, 'of')[0] ?? '');
    if (!req) continue;
    const state = associationStateOf(all, q);
    let out: Rec[] = [];
    let refusal = false;
    let accepting = false;
    if (state.status === 'p' && statusOf(all, req) === 'a') {
      const step = decideAssociation(sign.me, q, { status: 'c', refusal: '' }, now);
      out = [step, challenge(sign.me, step, bytesToHex(randomBytes(32)), now)];
    } else if (state.status === 'c' && state.step) {
      const answered = answeredStep(all, state.step);
      // A token attestation is refused in production posture, as upstream's verifier refuses it,
      // and accepted by a daemon started to accept them (test posture): the `a` step enacts the
      // association.
      if (answered && !peer.info.acceptTokenAttestations) {
        out = [
          decideAssociation(sign.me, q, { status: 'r', refusal: 'token-attestation-refused' }, now),
        ];
        refusal = true;
      } else if (answered) {
        const step = decideAssociation(sign.me, q, { status: 'a', refusal: '' }, now);
        out = [step, associate(sign.me, q, step, now)];
        accepting = true;
      }
    }
    if (out.length === 0) continue;
    if (sign.secret === null) {
      sign.refused++;
      continue;
    }
    const signed = await write(
      peer,
      PenLog.of(await peer.storage.log()),
      sign.me,
      sign.secret,
      out,
    );
    if (refusal) tokenRefused++;
    if (accepting) tokenAccepted++;
    await notify(peer, network, q.author, signed);
  }
  // A re-association an officer approved: the answered challenge is checked as any device's is,
  // and the association it enacts supersedes the registrant's earlier ones.
  for (const q of reassociationsOf(PenLog.of(await peer.storage.log()), authority)) {
    const all2 = PenLog.of(await peer.storage.log());
    const state = associationStateOf(all2, q);
    if (state.status !== 'c' || !state.step || !answeredStep(all2, state.step)) continue;
    const registrant = String(bodyOf(state.step).registrant);
    let out: Rec[];
    if (!peer.info.acceptTokenAttestations) {
      out = [
        decideReassociation(
          sign.me,
          q,
          { status: 'r', refusal: 'token-attestation-refused', registrant: '' },
          now,
        ),
      ];
    } else {
      const step = decideReassociation(sign.me, q, { status: 'a', refusal: '', registrant }, now);
      const earlier = liveAssociations(all2).filter((r) => r.body.registrant === registrant);
      out = [step, associate(sign.me, q, step, now, registrant, earlier)];
    }
    if (sign.secret === null) {
      sign.refused++;
      continue;
    }
    const signed = await write(peer, all2, sign.me, sign.secret, out);
    if (peer.info.acceptTokenAttestations) tokenAccepted++;
    else tokenRefused++;
    await notify(peer, network, q.author, signed);
  }
  return { tokenRefused, tokenAccepted };
}

async function peerSync(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const a = pickIntake(args, ['authority', 'network', ...APPROVAL]);
  intakeParty(peer);
  requireAuthority(a);
  requireNetwork(a);
  // The token is optional: without it a sync imports, and counts each step it could not sign.
  const secret = APPROVAL.some((k) => Object.hasOwn(a, k)) ? intakeSecret(peer, a) : null;
  try {
    const network = String(a.network);
    const { all, authority } = await resolve(peer, network, String(a.authority));
    const before = associations(all);
    const arrived = [...(waiting.get(peer) ?? []), ...(await peer.courier.collect())];
    const directory = directoryOf(all);
    // A voter is known by the key its registration request carries, held or arriving now.
    for (const r of [...all.records(), ...arrived]) {
      const b = bodyOf(r);
      if (
        (isCeremonyRequest(r) || isReassociation(r)) &&
        typeof b.key === 'string' &&
        r.author === userIdOf(b.key)
      )
        try {
          directory.add(r.author, b.key, 'person');
        } catch {
          // a name the directory already holds keeps its key
        }
    }
    const door = new Door(peer.storage, { concepts: peer.concepts, directory });
    let errors = 0;
    for (const r of arrived) {
      const v: Verdict = await door.arrive(r);
      if (typeof v === 'object' && 'refused' in v) errors++;
    }
    // Imported: what this sync newly holds, including a record that waited and then went in.
    const pending = door.pending();
    const imported = PenLog.of(await peer.storage.log());
    const count = new Set(
      arrived
        .filter((r) => all.get(r.id) === undefined && imported.get(r.id) !== undefined)
        .map((r) => r.id),
    ).size;
    waiting.set(peer, pending);
    const sign: Signing = { me: userIdOf(peer.vault.publicKey() ?? ''), secret, refused: 0 };
    const { tokenRefused, tokenAccepted } = await steps(peer, network, authority, sign);
    const after = PenLog.of(await peer.storage.log());
    return {
      imported: count,
      pending: pending.length,
      errors,
      associations: { before, after: associations(after) },
      challenges: challenges(after),
      attestation: {
        posture: attestationPosture(peer),
        token: { accepted: tokenAccepted, refused: tokenRefused },
        platform: { accepted: 0, refused: 0 },
      },
      refusals: tokenRefused > 0 ? ['token-attestation-refused'] : [],
      signingRefused: sign.refused,
      ms: ms(began),
    };
  } finally {
    secret?.fill(0);
  }
}

function bounded(v: unknown, fallback: number, max: number): number {
  if (v === undefined) return fallback;
  if (typeof v !== 'string' || !DIGITS.test(v)) throw intakeRefusal('bad-arg');
  const n = Number(v);
  if (n < 1 || n > max) throw intakeRefusal('bad-arg');
  return n;
}

function detailOf(v: unknown): boolean {
  if (v === undefined || v === false || v === 'false') return false;
  if (v === true || v === 'true') return true;
  throw intakeRefusal('bad-arg');
}

/** Upstream's `payloadAccess`: whether this officer's intake key opens the envelope. */
function accessOf(keys: IntakeKeys, r: Rec<CeremonyRequestBody>): string {
  const secret = keys.secretFor(r.body.sealedTo);
  if (secret === null) return 'not-a-recipient';
  try {
    const opened = openEnvelope(secret, r.body.envelope);
    if (opened === null) return 'unreadable';
    opened.fill(0);
    return 'opened';
  } finally {
    secret.fill(0);
  }
}

/** What a sealed record's envelope holds, as JSON, if this peer's intake key opens it. */
export function openedOf<T>(
  keys: IntakeKeys,
  r: Rec<{ readonly sealedTo: string; readonly envelope: Envelope }>,
): T | null {
  const secret = keys.secretFor(r.body.sealedTo);
  if (secret === null) return null;
  try {
    const opened = openEnvelope(secret, r.body.envelope);
    if (opened === null) return null;
    try {
      return JSON.parse(new TextDecoder().decode(opened)) as T;
    } catch {
      return null;
    } finally {
      opened.fill(0);
    }
  } finally {
    secret.fill(0);
  }
}

/** The tiers a request's envelope holds, if this peer's intake key opens it. */
export const tiersOf = (keys: IntakeKeys, r: Rec<CeremonyRequestBody>): Tiers | null =>
  openedOf<Tiers>(keys, r);

async function registrations(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const a = pickIntake(args, ['authority', 'network', 'status', 'pageSize', 'max', 'detail']);
  intakeParty(peer);
  requireAuthority(a);
  requireNetwork(a);
  if (a.status !== undefined && (typeof a.status !== 'string' || !/^[par]$/.test(a.status)))
    throw intakeRefusal('status-invalid');
  bounded(a.pageSize, REGISTRATIONS_DEFAULT_PAGE_SIZE, REGISTRATIONS_HARD_CAP);
  const max = bounded(a.max, REGISTRATIONS_HARD_CAP, REGISTRATIONS_HARD_CAP);
  const detail = detailOf(a.detail);
  const { all, authority } = await resolve(peer, String(a.network), String(a.authority));
  const keys = new IntakeKeys(peer.vault.dir);
  const mine = requestsOf(all, authority);
  const listed = mine.filter((r) => a.status === undefined || statusOf(all, r) === a.status);
  const rows: Record<string, unknown>[] = listed.slice(0, max).map((r) => ({
    requestId: r.body.registrant,
    status: statusOf(all, r),
    issuerType: 'registrant',
    receivedAt: new Date(r.stamp).toISOString(),
    // Upstream's flag: another request of the same voter was refused.
    hasPriorRejections: mine.some(
      (x) => x.author === r.author && x.id !== r.id && statusOf(all, x) === 'r',
    ),
    payloadAccess: accessOf(keys, r),
    duplicateClosure: null,
  }));
  let detailMs: number | undefined;
  if (detail) {
    const d0 = performance.now();
    // Upstream's approve blockers for a pending row: none while its answers open.
    for (const row of rows)
      if (row.status === 'p')
        row.blockers = row.payloadAccess === 'opened' ? [] : ['content-unreadable'];
    detailMs = ms(d0);
  }
  const counts = { pending: 0, approved: 0, rejected: 0, other: 0, challenges: 0, associations: 0 };
  for (const row of rows) {
    if (row.status === 'p') counts.pending++;
    else if (row.status === 'a') counts.approved++;
    else if (row.status === 'r') counts.rejected++;
    else counts.other++;
  }
  counts.challenges = challenges(all);
  counts.associations = associations(all);
  const me = userIdOf(peer.vault.publicKey() ?? '');
  return {
    posture: attestationPosture(peer),
    intake: intakeState(keys, all, authority, me, Date.now()),
    attestationRows: attestationRows(all, authority),
    counts,
    rows,
    truncated: listed.length > max,
    ...(detailMs === undefined ? {} : { detailMs }),
    ms: ms(began),
  };
}

async function associationRequests(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const a = pickIntake(args, ['network', 'authority', 'status']);
  intakeParty(peer);
  requireNetwork(a);
  requireAuthority(a);
  // Upstream's read verbs refuse a bad status in the officer verbs' class.
  if (a.status !== undefined && (typeof a.status !== 'string' || !/^[a-z]$/.test(a.status)))
    throw verbRefusal('status-invalid');
  const { all, authority } = await resolve(peer, String(a.network), String(a.authority));
  // Upstream lists the newest first, re-associations among them.
  const requests = [...associationRequestsOf(all, authority), ...reassociationsOf(all, authority)]
    .sort((x, y) => y.stamp - x.stamp || (x.body.request < y.body.request ? 1 : -1))
    .map((r) => ({ r, state: associationStateOf(all, r) }))
    .filter(({ state }) => a.status === undefined || state.status === a.status)
    .slice(0, 100);
  return {
    requests: requests.map(({ r, state }) => ({
      requestId: r.body.request,
      registrantId: isReassociation(r) ? UNRESOLVED : (r.body as AssociationRequestBody).registrant,
      deviceKey8: r.body.deviceKey.slice(-8),
      status: state.status,
      submittedAt: new Date(r.stamp).toISOString(),
      decidedAt: state.decidedAt === null ? null : new Date(state.decidedAt).toISOString(),
    })),
    ms: ms(began),
  };
}

/** Upstream's `requireRequestArg`. */
function requestArg(a: Answer): string {
  if (typeof a.request !== 'string' || a.request === '') throw intakeRefusal('request-required');
  return a.request;
}

/** Upstream's `parseChecklistArg` and the D-07 gate. */
function checklistArg(a: Answer): ChecklistItem[] {
  if (typeof a.checklist !== 'string') throw intakeRefusal('checklist-required');
  const items = a.checklist
    .split(',')
    .map((x) => x.trim())
    .filter((x) => x !== '');
  if (items.length === 0) throw intakeRefusal('checklist-required');
  if (items.some((x) => !(CHECKLIST_ITEMS as readonly string[]).includes(x)))
    throw intakeRefusal('checklist-invalid', ['VerbRefusal', 'Error']);
  const canonical = CHECKLIST_ITEMS.filter((i) => items.includes(i));
  if (!checklistGateMet(canonical)) throw intakeRefusal('checklist-incomplete');
  return canonical;
}

export const REASON_FILE_MAX_BYTES = 1024;

/** Upstream's `readReasonFile`: an absolute 0600 file, at most 1024 bytes, not blank. */
function reasonOf(path: unknown): string {
  if (typeof path !== 'string' || !isAbsolute(path)) throw intakeRefusal('reason-required');
  const got = readPrivate(path, REASON_FILE_MAX_BYTES);
  if (got === null || typeof got === 'object' || got === '') throw intakeRefusal('reason-required');
  return got;
}

const blocked = (blockers: readonly string[]): Refusal =>
  new Refusal('VerbRefusal', 'blocked', `intake verb refused (blocked: ${blockers.join(',')})`, [
    'VerbRefusal',
  ]);

interface Decided {
  readonly requestId: string;
  readonly readMs: number;
  readonly decideMs: number;
  readonly publishMs: number;
}

/**
 * Approve or refuse: upstream's order. Arguments, the party, the checklist gate and the reason
 * before any token read; the token before any read of the network; then the request, its
 * blockers, the signed decision, and the voter's notice.
 */
async function decideVerb(peer: Peer, args: Answer, outcome: 'a' | 'r'): Promise<Decided> {
  const extra = outcome === 'r' ? ['reasonFile'] : [];
  const a = pickIntake(args, [
    'authority',
    'network',
    'request',
    'checklist',
    ...extra,
    ...APPROVAL,
  ]);
  intakeParty(peer);
  const requestId = requestArg(a);
  requireAuthority(a);
  requireNetwork(a);
  const checklist = checklistArg(a);
  const reason = outcome === 'r' ? reasonOf(a.reasonFile) : null;
  const secret = intakeSecret(peer, a);
  try {
    const r0 = performance.now();
    const network = String(a.network);
    const { all, authority } = await resolve(peer, network, String(a.authority));
    const req = requestsOf(all, authority).find((r) => r.body.registrant === requestId);
    if (!req) throw intakeRefusal('request-not-found');
    const readMs = ms(r0);
    const pending = statusOf(all, req) === 'p';
    const opened = accessOf(new IntakeKeys(peer.vault.dir), req) === 'opened';
    // Upstream's blockers: a decided request has no task left to approve it with.
    const blockers =
      outcome === 'a'
        ? [
            ...(pending ? [] : ['not-pending', 'no-task']),
            ...(opened ? [] : ['content-unreadable']),
          ]
        : pending
          ? []
          : ['not-pending'];
    if (blockers.length > 0) throw blocked(blockers);
    const d0 = performance.now();
    const me = userIdOf(peer.vault.publicKey() ?? '');
    const decision = decideRequest(
      me,
      req,
      {
        outcome,
        checklist,
        reasonDigest: reason === null ? '' : sha256Hex(new TextEncoder().encode(reason)),
      },
      Date.now(),
    );
    const at = Date.now();
    // An approval enacts the registrant and its public tier with the decision (upstream's
    // `finalizeRegistrantApproval`).
    const tiers = outcome === 'a' ? tiersOf(new IntakeKeys(peer.vault.dir), req) : null;
    const enacted =
      outcome === 'a' && tiers !== null ? enactRegistrant(me, req, decision, at, tiers) : null;
    const signed = await write(peer, all, me, secret, [
      decision,
      ...(enacted && tiers ? [enacted, registrantPublic(me, enacted, tiers.public, at)] : []),
    ]);
    const decideMs = ms(d0);
    const p0 = performance.now();
    await notify(peer, network, req.author, signed);
    return { requestId, readMs, decideMs, publishMs: ms(p0) };
  } finally {
    secret.fill(0);
  }
}

async function approve(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const d = await decideVerb(peer, args, 'a');
  return {
    requestId: d.requestId,
    published: 'published',
    readMs: d.readMs,
    decideMs: d.decideMs,
    publishMs: d.publishMs,
    ms: ms(began),
  };
}

async function refuse(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const d = await decideVerb(peer, args, 'r');
  return { requestId: d.requestId, published: 'published', taskClose: 'closed', ms: ms(began) };
}

export const INTAKE_CEREMONY_VERBS: Registry = {
  approve,
  refuse,
  'peer-sync': peerSync,
  registrations,
  'association-requests': associationRequests,
};
