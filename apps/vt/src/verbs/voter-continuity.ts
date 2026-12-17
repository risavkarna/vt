/**
 * The voter's continuity verbs (track 3): `registration-code`, in upstream's arguments, refusal
 * codes and answers (`vote-cli` `verbs/voter/continuity-verbs.ts` and workflows'
 * `resolveRegistrationCodeAvailability`, read at a8b3835).
 *
 * The registration code is what lets a voter's new device take over its registration. Upstream
 * derives it from a deterministic signature of the registrant id by the voter's identity key;
 * vt derives it the same way, with the voter's Ed25519 key, so it is reproducible from that key
 * alone and never stored.
 *
 * @module
 */

import { randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { performance } from 'node:perf_hooks';

import { targets, type PenLog, type Rec } from '@cosys/meta';

import { ATTESTATION_ANSWER, ATTESTATION_CHALLENGE, REGISTRATION_REQUEST, key } from '../concepts';
import type { Answer } from '../ctl/protocol';
import type { Peer, Registry } from '../daemon/peer';
import { answer, isCeremonyRequest, sealEnvelope, type ChallengeBody } from '../election/ceremony';
import {
  IDENTITY_FIELDS,
  isReassociation,
  normalizeCode,
  reassociationRequest,
  registrationCode,
  type Evidence,
  type ReassociationBody,
} from '../election/reassociation';
import { liveAssociations, registrantsOf, retired } from '../election/registrant';
import { userIdOf } from '../governance/found';
import { SecretFileRefused, readPrivate, writeSecret } from '../secret-files';
import { associationStateOf } from './intake-ceremony';
import { networkVerbError } from './refusals';
import { voterRefusal } from './join';
import {
  approve,
  ceremonyRefusal,
  deposit,
  intakeKeyOf,
  signed,
  takeNotices,
  type Approved,
} from './voter-ceremony';
import { networkArg, openVoterNetwork, party, pick } from './voter-reads';

const APPROVAL = ['tokenFile', 'approvalToken'];
const ms = (began: number): number => Math.round(performance.now() - began);

type Availability =
  | { readonly kind: 'available'; readonly code: string }
  | { readonly kind: 'not-registered' | 'not-holder' | 'not-sent' }
  | { readonly kind: 'unavailable'; readonly reason: string };

async function registrationCodeVerb(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const a = pick(args, ['network', 'codeFile', ...APPROVAL]);
  party(peer);
  const network = networkArg(a);
  if (typeof a.codeFile !== 'string') throw voterRefusal('code-file-required');
  const ok = approve(peer, a);
  try {
    const opened = await openVoterNetwork(peer, network);
    const all = await takeNotices(peer);
    const availability = ((): Availability => {
      // The voter's device key is its identity key (deviation X8).
      const heads = registrantsOf(all);
      const registrant = liveAssociations(all)
        .filter((r) => r.body.deviceKey === ok.pub)
        .map((r) => r.body.registrant)
        .find((id) => {
          const head = heads.get(id);
          const req = head && all.get(head.refs.find((x) => x.role === 'enacts')?.target ?? '');
          const request = req && all.get(req.refs.find((x) => x.role === 'decides')?.target ?? '');
          const proposal = request && all.get(request.refs[0]?.target ?? '');
          return (
            head?.body.status === 'a' &&
            (proposal?.body as { authority?: unknown } | undefined)?.authority === opened.authority
          );
        });
      if (registrant === undefined) return { kind: 'not-registered' };
      // The holder is the key the approved request carried.
      const own = all
        .records()
        .filter((r) => r.concept === key(REGISTRATION_REQUEST))
        .filter(isCeremonyRequest)
        .filter((r) => r.body.registrant === registrant);
      const holder = own[0]?.body.key;
      if (holder === undefined) return { kind: 'unavailable', reason: 'holder-key-missing' };
      if (holder !== ok.pub) return { kind: 'not-holder' };
      if (!own.some((r) => r.author === ok.me)) return { kind: 'not-sent' };
      return { kind: 'available', code: registrationCode(registrant, ok.secret) };
    })();
    if (availability.kind !== 'available')
      return {
        available: false,
        kind: availability.kind,
        reason: availability.kind === 'unavailable' ? availability.reason : null,
        ms: ms(began),
      };
    try {
      writeSecret(a.codeFile, availability.code);
    } catch (e) {
      if (e instanceof SecretFileRefused) throw networkVerbError(e.code);
      throw e;
    }
    return { available: true, codeFile: a.codeFile, ms: ms(began) };
  } finally {
    ok.secret.fill(0);
  }
}

/** Upstream's `SECRET_SOURCE_MAX_BYTES`. */
const SECRET_SOURCE_MAX_BYTES = 16_384;
/** Upstream's `REQUEST_RE`. */
const REQUEST = /^[A-Za-z0-9._:-]{8,128}$/;

/** Upstream's `readSecretSource`: an absolute private file's text, trimmed. */
function readSecretSource(path: unknown): string {
  if (typeof path !== 'string' || !isAbsolute(path)) throw networkVerbError('secret-path-relative');
  const got = readPrivate(path, SECRET_SOURCE_MAX_BYTES);
  if (got === null) throw networkVerbError('secret-file-missing');
  if (typeof got === 'object') throw networkVerbError(`secret-file-${got.fault}`);
  return got;
}

/** Upstream's `evidenceFrom` and `reassociationExtrasFor`: exactly one kind, normalised. */
function evidenceFrom(a: Answer): Evidence {
  if ((a.codeFile === undefined) === (a.identityFile === undefined))
    throw voterRefusal('evidence-required');
  if (a.codeFile !== undefined) {
    const code = normalizeCode(readSecretSource(a.codeFile));
    if (code === undefined) throw ceremonyRefusal('ceremony-failed', 'TypeError');
    return { kind: 'code', code };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readSecretSource(a.identityFile));
  } catch (e) {
    if (e instanceof SyntaxError) throw voterRefusal('identity-file-invalid');
    throw e;
  }
  const p = (parsed ?? {}) as Record<string, unknown>;
  const fields = IDENTITY_FIELDS.map((name) => ({
    name,
    value: typeof p[name] === 'string' ? p[name].trim() : '',
  })).filter((f) => f.value !== '');
  if (fields.length === 0) throw ceremonyRefusal('ceremony-failed', 'TypeError');
  return { kind: 'identity', fields };
}

type Progress =
  | { readonly kind: 'pending'; readonly answered: boolean }
  | { readonly kind: 'approved' | 'rejected' };

/** This device's own re-association requests to an authority, newest first. */
const ownRequests = (all: PenLog, me: string, authority: string): Rec<ReassociationBody>[] =>
  all
    .records()
    .filter(isReassociation)
    .filter((r) => r.author === me && r.body.authority === authority)
    .sort((a, b) => b.stamp - a.stamp || (a.id < b.id ? 1 : -1));

/** The challenge of a re-association's `c` step, if one is held. */
function challengeOf(all: PenLog, q: Rec): Rec<ChallengeBody> | undefined {
  const state = associationStateOf(all, q);
  const step = state.status === 'c' ? state.step : undefined;
  return step
    ? (all
        .records()
        .find(
          (r) => r.concept === key(ATTESTATION_CHALLENGE) && targets(r, 'of')[0] === step.id,
        ) as Rec<ChallengeBody> | undefined)
    : undefined;
}

/**
 * Upstream's `advanceReassociation`, over the officer's notices: an approval wins, then a
 * rejection; a challenge not yet answered is answered with a token attestation signed by this
 * device's key.
 */
async function advance(
  peer: Peer,
  network: string,
  authority: string,
  ok: Approved,
  requestId: string,
  answered: boolean,
): Promise<Progress> {
  const all = await takeNotices(peer);
  const q = ownRequests(all, ok.me, authority).find((r) => r.body.request === requestId);
  if (!q) return { kind: 'pending', answered };
  const status = associationStateOf(all, q).status;
  if (status === 'a') return { kind: 'approved' };
  if (status === 'r') return { kind: 'rejected' };
  const c = challengeOf(all, q);
  if (!c) return { kind: 'pending', answered };
  const held = all
    .records()
    .some((r) => r.concept === key(ATTESTATION_ANSWER) && targets(r, 'answers')[0] === c.id);
  if (!held && !answered) {
    const r = signed(peer, all, ok, answer(ok.me, c, Date.now()));
    await deposit(peer, network, r);
    await peer.storage.append(r);
  }
  return { kind: 'pending', answered: true };
}

async function reassociate(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const a = pick(args, ['network', 'codeFile', 'identityFile', 'election', ...APPROVAL]);
  party(peer);
  const network = networkArg(a);
  const evidence = evidenceFrom(a);
  const ok = approve(peer, a);
  try {
    const o = await openVoterNetwork(peer, network);
    const all = await takeNotices(peer);
    const now = Date.now();
    const requestId = randomUUID();
    const intake = intakeKeyOf(
      all,
      o.authority,
      now,
      requestId,
      peer.cadre.joinedOfficers(network),
    );
    const plain = new TextEncoder().encode(JSON.stringify(evidence));
    const body: ReassociationBody = {
      authority: o.authority,
      request: requestId,
      deviceKey: ok.pub,
      key: ok.pub,
      sealedTo: intake.body.key,
      envelope: sealEnvelope(intake.body.key, plain),
    };
    plain.fill(0);
    const r = signed(peer, all, ok, reassociationRequest(ok.me, intake, body, now));
    await deposit(peer, network, r);
    await peer.storage.append(r);
    const progress = await advance(peer, network, o.authority, ok, requestId, false);
    return { requestId, evidence: evidence.kind, progress, ms: ms(began) };
  } finally {
    ok.secret.fill(0);
  }
}

async function reassociateAdvance(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const a = pick(args, ['network', 'request', 'answered', 'election', ...APPROVAL]);
  party(peer);
  const network = networkArg(a);
  if (typeof a.request !== 'string' || !REQUEST.test(a.request))
    throw voterRefusal('request-required');
  if (a.answered !== undefined && a.answered !== true) throw voterRefusal('bad-arg');
  const requestId = a.request;
  const ok = approve(peer, a);
  try {
    const o = await openVoterNetwork(peer, network);
    const progress = await advance(peer, network, o.authority, ok, requestId, a.answered === true);
    return { requestId, progress, ms: ms(began) };
  } finally {
    ok.secret.fill(0);
  }
}

/** Upstream's `resolveReassociationResume`: the newest own request, from what this voter holds. */
async function reassociationStatus(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const a = pick(args, ['network']);
  party(peer);
  const network = networkArg(a);
  const o = await openVoterNetwork(peer, network);
  const pub = peer.vault.publicKey();
  const all = await takeNotices(peer);
  const newest =
    pub === null
      ? undefined
      : ownRequests(all, userIdOf(pub), o.authority).find((r) => r.body.deviceKey === pub);
  const status = newest ? associationStateOf(all, newest).status : undefined;
  if (newest && (status === 'p' || status === 'c')) {
    const nonce = challengeOf(all, newest)?.body.nonce;
    return {
      kind: 'pending',
      requestId: newest.body.request,
      ...(nonce === undefined ? {} : { challengeNonce: nonce }),
      ms: ms(began),
    };
  }
  return { kind: status === 'a' ? 'approved' : 'fresh', ms: ms(began) };
}

/** Upstream's `resolveDeviceRetired`: false with no identity, or on any read failure. */
async function deviceRetired(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const a = pick(args, ['network']);
  party(peer);
  const network = networkArg(a);
  await openVoterNetwork(peer, network);
  const pub = peer.vault.publicKey();
  const out = pub === null ? false : retired(await takeNotices(peer), pub);
  return { retired: out, ms: ms(began) };
}

export const VOTER_CONTINUITY_VERBS: Registry = {
  'registration-code': registrationCodeVerb,
  reassociate,
  'reassociate-advance': reassociateAdvance,
  'reassociation-status': reassociationStatus,
  'device-retired': deviceRetired,
};
