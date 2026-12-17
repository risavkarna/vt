/**
 * The voter's side of the registration ceremony (track 3): `register`, `stage-association` and
 * `read-decision`, in upstream's arguments, refusal codes and answers (`vote-cli` `register.ts`,
 * `stage-association.ts`, `read-decision.ts` and `ceremony-step.ts`, read at a8b3835).
 *
 * Upstream stages a request on the authority's strand; vt deposits it in the mailbox of each
 * officer party the voter joined through (deviation X8), where the officer's `peer-sync` collects
 * it. The voter keeps its own copy, and its attempt (`src/attempts.ts`), as upstream keeps its
 * attempt store. The answers, sealed to an officer's intake key, never leave the device otherwise.
 *
 * The step counts are upstream's ceremony steps: `register` runs six (election, network,
 * transports, resume, device key, registration submit), `stage-association` two more.
 *
 * @module
 */

import { randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { performance } from 'node:perf_hooks';

import { bytesToHex, sha256Hex, signingPublicKey } from '@cosys/crypto';
import { PenLog, targets, type Rec } from '@cosys/meta';

import {
  ASSOCIATION_DECISION,
  ASSOCIATION_REQUEST,
  ATTESTATION_CHALLENGE,
  ELECTION_PROPOSAL,
  REGISTRATION_DECISION,
  REGISTRATION_REQUEST,
  key,
} from '../concepts';
import type { Answer } from '../ctl/protocol';
import type { Peer, Registry } from '../daemon/peer';
import { Door } from '../door';
import type { Staged } from '../attempts';
import {
  answer,
  associationRequest,
  deviceKeyTag,
  isCeremonyRequest,
  registrationRequest,
  sealEnvelope,
  type AssociationDecisionBody,
  type CeremonyDecisionBody,
  type ChallengeBody,
  type Tiers,
} from '../election/ceremony';
import { currentEncryptionKey } from '../election/intake';
import { policyOf } from '../election/policy';
import { bindCode, registrationCode } from '../election/reassociation';
import { liveAssociations, registrantsOf } from '../election/registrant';
import { managersOf, type ElectionProposalBody } from '../election/setup';
import { userIdOf } from '../governance/found';
import { readPrivate } from '../secret-files';
import { Signer } from '../signing';
import { validate } from '../validation';
import { TokenRefused } from '../vault';
import { voterRefusal } from './join';
import { directoryOf, held } from './officer';
import { Refusal } from './refusals';
import { tokenForm } from './registration-policy';
import {
  formOf,
  networkArg,
  openVoterNetwork,
  party,
  pick,
  pickElection,
  type FormField,
} from './voter-reads';

type Body = Readonly<Record<string, unknown>>;

const APPROVAL = ['tokenFile', 'approvalToken'];
export const REGISTRANT_FILE_MAX_BYTES = 8_192;
export const REGISTRANT_FIELD_MAX_CHARS = 256;
export const REGISTRANT_EXTRA_FIELDS_MAX = 32;
export const REGISTRANT_EXTRA_NAME_MAX_CHARS = 64;
export const READ_DECISION_WAIT_MAX_MS = 1_800_000;
export const READ_DECISION_POLL_MS = 2_000;
const WAIT_FOR = ['registered', 'challenge', 'closed', 'decided'] as const;
type WaitFor = (typeof WAIT_FOR)[number];

const DRAFT_FIELDS = [
  'firstName',
  'lastName',
  'dob',
  'email',
  'phone',
  'addressLine1',
  'addressLine2',
  'addressLine3',
  'party',
] as const;

interface Draft {
  readonly fields: Readonly<Record<string, string>>;
  readonly district?: string;
  readonly extraFields?: Readonly<Record<string, string>>;
}

const ms = (began: number): number => Math.round(performance.now() - began);

/** A refusal upstream's ceremony raises: its voter code, with the error behind it. */
export const ceremonyRefusal = (code: string, cause: string): Refusal =>
  new Refusal('VerbRefusal', code, `voter verb refused (${code})`, ['VerbRefusal', cause]);

/** Upstream's `readRegistrantFile`: an absolute 0600 JSON file of the nine draft fields. */
export function readRegistrantFile(path: unknown): Draft {
  if (typeof path !== 'string' || path === '' || !isAbsolute(path))
    throw voterRefusal('registrant-file-required');
  const got = readPrivate(path, REGISTRANT_FILE_MAX_BYTES);
  if (got === null) throw voterRefusal('registrant-file-missing');
  if (typeof got === 'object') throw voterRefusal('registrant-file-mode');
  let parsed: unknown;
  try {
    parsed = JSON.parse(got);
  } catch {
    throw voterRefusal('registrant-invalid');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))
    throw voterRefusal('registrant-invalid');
  const short = (v: unknown): v is string =>
    typeof v === 'string' && v.length <= REGISTRANT_FIELD_MAX_CHARS;
  const fields: Record<string, string> = Object.fromEntries(DRAFT_FIELDS.map((f) => [f, '']));
  let district: string | undefined;
  let extraFields: Record<string, string> | undefined;
  for (const [k, v] of Object.entries(parsed as Body)) {
    if (k === 'extraFields') {
      if (v === null || typeof v !== 'object' || Array.isArray(v))
        throw voterRefusal('registrant-invalid');
      const entries = Object.entries(v as Body);
      if (entries.length > REGISTRANT_EXTRA_FIELDS_MAX) throw voterRefusal('registrant-invalid');
      extraFields = {};
      for (const [name, value] of entries) {
        if (name === '' || name.length > REGISTRANT_EXTRA_NAME_MAX_CHARS || !short(value))
          throw voterRefusal('registrant-invalid');
        extraFields[name] = value;
      }
      continue;
    }
    if (k !== 'district' && !(DRAFT_FIELDS as readonly string[]).includes(k))
      throw voterRefusal('registrant-invalid');
    if (!short(v)) throw voterRefusal('registrant-invalid');
    if (k === 'district') district = v;
    else fields[k] = v;
  }
  if (fields.firstName === '' || fields.lastName === '') throw voterRefusal('registrant-invalid');
  return {
    fields,
    ...(district === undefined ? {} : { district }),
    ...(extraFields === undefined ? {} : { extraFields }),
  };
}

/** Upstream's `registrationAnswer`. */
function answerOf(f: FormField, d: Draft): string {
  const v =
    f.kind === 'custom'
      ? d.extraFields?.[f.fieldName]
      : f.kind === 'district'
        ? d.district
        : d.fields[f.kind];
  return typeof v === 'string' ? v.trim() : '';
}

/** Upstream's `buildRegistrationTiers`. */
function tiersOf(form: readonly FormField[], d: Draft): Tiers {
  const pub: Record<string, unknown> = {};
  const extra: Record<string, string> = {};
  const privateDetails: { name: string; value: string }[] = [];
  const selectiveDetails: { name: string; value: string }[] = [];
  for (const f of form) {
    const value = answerOf(f, d);
    if (value === '') continue;
    if (f.tier === 'public') {
      if (f.kind === 'firstName' || f.kind === 'lastName' || f.kind === 'district')
        pub[f.kind] = value;
      else extra[f.fieldName] = value;
    } else if (f.tier === 'private') privateDetails.push({ name: f.fieldName, value });
    else selectiveDetails.push({ name: f.fieldName, value });
  }
  if (Object.keys(extra).length > 0) pub.extraFields = extra;
  return { public: pub, privateDetails, selectiveDetails };
}

export interface Approved {
  readonly secret: Uint8Array;
  readonly pub: string;
  readonly me: string;
}

/** Upstream's `withVoterApproval`: a token, and the identity the voter joined with. */
export function approve(peer: Peer, a: Answer): Approved {
  const tokenFile = tokenForm(a);
  const pub = peer.vault.publicKey();
  if (pub === null) throw voterRefusal('identity-absent');
  peer.authPrompts++;
  let secret: Uint8Array;
  try {
    secret = peer.vault.key(tokenFile).secret;
  } catch (e) {
    if (e instanceof TokenRefused)
      throw new Refusal('VerbRefusal', 'token-refused', 'voter verb refused (token-refused)', [
        'VerbRefusal',
        'TokenSignerError',
        'KeyVaultError',
      ]);
    throw e;
  }
  if (bytesToHex(signingPublicKey(secret)) !== pub) {
    secret.fill(0);
    throw voterRefusal('identity-absent');
  }
  return { secret, pub, me: userIdOf(pub) };
}

/** Signs and checks a record against what the voter holds, with its own key known. */
export function signed(peer: Peer, all: PenLog, ok: Approved, r: Rec): Rec {
  const s = new Signer(ok.me, 'person', ok.secret).sign(r);
  const at = { concepts: peer.concepts, directory: directoryOf(all, { id: ok.me, key: ok.pub }) };
  if (validate(s, all, at) !== 'valid') throw ceremonyRefusal('ceremony-failed', 'Error');
  return s;
}

/** Leaves a record in each officer party's mailbox; at least one must take it. */
export async function deposit(peer: Peer, network: string, r: Rec): Promise<void> {
  let taken = false;
  for (const p of peer.cadre.joinedThrough(network))
    if ((await peer.courier.deposit(p, r)) === 'deposited') taken = true;
  if (!taken) throw ceremonyRefusal('authority-unreachable', 'Error');
}

/** The election a request is for: the one named, or the one upstream's voter picks. */
function electionFor(
  all: PenLog,
  o: Awaited<ReturnType<typeof openVoterNetwork>>,
  named: string | undefined,
  now: number,
): Rec<ElectionProposalBody> {
  const p =
    named === undefined
      ? pickElection(o, now)
      : o.log
          .records()
          .filter(
            (r): r is Rec<ElectionProposalBody> =>
              r.concept === key(ELECTION_PROPOSAL) &&
              (r.body as ElectionProposalBody).authority === o.authority &&
              (r.body as ElectionProposalBody).election === named,
          )
          .sort((a, b) => b.stamp - a.stamp)[0];
  if (!p || !all.get(p.id)) throw ceremonyRefusal('no-election', 'NoElectionConfiguredError');
  return p;
}

/**
 * The intake key a request is sealed to: the current key of one `vrg` officer of the election's
 * authority. Without `shard`, upstream's choice, the first such officer's. With it, the officers
 * that publish a key share the requests, each taking those whose shard hashes to it, so intake
 * runs on as many officers as hold a key (2026-12-17, the network bench: one officer serialised
 * every join). The officer that admitted the voter (`admittedBy`, from its admission) comes
 * first, so each officer takes the intake of the voters it admits. With one officer holding a key,
 * every choice is that officer's.
 */
export function intakeKeyOf(
  all: PenLog,
  authority: string,
  now: number,
  shard?: string,
  admittedBy: readonly string[] = [],
): Rec<{ key: string }> {
  const officers = [...(managersOf(all, authority, now, 'vrg')?.officers ?? [])].sort();
  // The officer that admitted the voter takes its intake, when it is one that publishes a key.
  for (const o of admittedBy) {
    const k = officers.includes(o) ? currentEncryptionKey(all, o) : undefined;
    if (k) return k;
  }
  const keys = officers.flatMap((o) => {
    const k = currentEncryptionKey(all, o);
    return k ? [k] : [];
  });
  const at =
    shard === undefined || keys.length < 2
      ? 0
      : Number.parseInt(sha256Hex(new TextEncoder().encode(shard)).slice(0, 8), 16) % keys.length;
  const k = keys[at];
  if (!k) throw ceremonyRefusal('ceremony-failed', 'IntakeError');
  return k;
}

/**
 * The prompts upstream's ceremony asks for past the identity preflight on the way to each milestone.
 * Its ceremony opens the device key for each signature and seal it makes (its vault's
 * `authPromptCount`), and it makes more of them than vt, which signs each record once; counted here so
 * a voter's readback compares. Measured against upstream a8b3835 with a readback after each step of
 * the `voted` script: register 5 in all, stage-association 2, answer-challenge 4.
 */
const CEREMONY_PROMPTS = { staged: 4, associated: 1, answered: 3 } as const;

async function register(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const a = pick(args, ['network', 'registrantFile', 'election', ...APPROVAL]);
  party(peer);
  const network = networkArg(a);
  const named = typeof a.election === 'string' && a.election !== '' ? a.election : undefined;
  const draft = readRegistrantFile(a.registrantFile);
  const ok = approve(peer, a);
  try {
    const stored = peer.attempts.current();
    if (stored !== null && stored.identity === ok.pub)
      return {
        alreadyStaged: true,
        registrantId: stored.registrant,
        deviceKeyTag: deviceKeyTag(stored.identity),
        ms: ms(began),
      };
    const now = Date.now();
    const o = await openVoterNetwork(peer, network);
    const all = await held(peer);
    const proposal = electionFor(all, o, named, now);
    if (now >= proposal.body.timeline.registrationEnds)
      throw ceremonyRefusal('registration-closed', 'RegistrationRequestClosedError');
    const form = formOf(policyOf(all, proposal.body.election).fields.map((f) => f.body));
    if (form.some((f) => f.required && answerOf(f, draft) === ''))
      throw ceremonyRefusal('missing-required-fields', 'RegistrationMissingFieldsError');
    const registrant = randomUUID();
    const sealedTo = intakeKeyOf(
      all,
      o.authority,
      now,
      registrant,
      peer.cadre.joinedOfficers(network),
    ).body.key;
    // Upstream mints the registration code at submit and seals it with its binding.
    const code = registrationCode(registrant, ok.secret);
    const tiers = new TextEncoder().encode(
      JSON.stringify({
        ...tiersOf(form, draft),
        registrationCode: code,
        codeBinding: bindCode(registrant, code, ok.secret),
      }),
    );
    const request = signed(
      peer,
      all,
      ok,
      registrationRequest(
        ok.me,
        proposal,
        { registrant, key: ok.pub, sealedTo, envelope: sealEnvelope(sealedTo, tiers) },
        now,
      ),
    );
    tiers.fill(0);
    await deposit(peer, network, request);
    await peer.storage.append(request);
    peer.attempts.begin({
      network,
      election: proposal.body.election,
      registrant,
      association: randomUUID(),
      identity: ok.pub,
      request: request.id,
    });
    peer.authPrompts += CEREMONY_PROMPTS.staged;
    return {
      registrantId: registrant,
      electionId: proposal.body.election,
      milestone: 'registration-staged',
      deviceKeyTag: deviceKeyTag(ok.pub),
      steps: 6,
      ms: ms(began),
    };
  } finally {
    ok.secret.fill(0);
  }
}

async function stageAssociation(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const a = pick(args, ['network', ...APPROVAL]);
  party(peer);
  const network = networkArg(a);
  const stored = peer.attempts.current();
  if (stored === null) throw voterRefusal('no-attempt');
  const ok = approve(peer, a);
  try {
    const reply = {
      registrantId: stored.registrant,
      associationRequestId: stored.association,
      milestone: 'association-staged',
      deviceKeyTag: deviceKeyTag(stored.identity),
      steps: 8,
    };
    if (stored.associationStaged) return { ...reply, ms: ms(began) };
    await openVoterNetwork(peer, network);
    await stage(peer, network, stored, ok);
    return { ...reply, ms: ms(began) };
  } finally {
    ok.secret.fill(0);
  }
}

/** Signs the attempt's association request and deposits it with the officers. */
async function stage(peer: Peer, network: string, stored: Staged, ok: Approved): Promise<Staged> {
  const all = await held(peer);
  const request = all.get(stored.request);
  if (!request || !isCeremonyRequest(request)) throw ceremonyRefusal('ceremony-failed', 'Error');
  const r = signed(
    peer,
    all,
    ok,
    associationRequest(request, stored.association, ok.pub, Date.now()),
  );
  await deposit(peer, network, r);
  await peer.storage.append(r);
  peer.attempts.associated(stored.registrant, r.id);
  peer.authPrompts += CEREMONY_PROMPTS.associated;
  return { ...stored, associationStaged: true, associationRecord: r.id };
}

export const ANSWER_WAIT_MIN_MS = 1_000;
export const ANSWER_WAIT_MAX_MS = 1_800_000;
export const ANSWER_WAIT_DEFAULT_MS = 300_000;

/**
 * Upstream's `answer-challenge`: the ceremony resumed to its end. It stages the association if the
 * attempt has not, waits for the officer's challenge, and answers it with a token attestation
 * signed by the voter's key; the attempt is then done. A refused registration closes the attempt.
 */
async function answerChallenge(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const a = pick(args, ['network', 'waitMs', ...APPROVAL]);
  party(peer);
  const network = networkArg(a);
  const waitMs = waitMsOf(a.waitMs, ANSWER_WAIT_MIN_MS, ANSWER_WAIT_MAX_MS, ANSWER_WAIT_DEFAULT_MS);
  let stored = peer.attempts.current();
  if (stored === null) throw voterRefusal('no-attempt');
  const ok = approve(peer, a);
  try {
    await openVoterNetwork(peer, network);
    if (!stored.associationStaged) stored = await stage(peer, network, stored, ok);
    const deadline = Date.now() + waitMs;
    for (;;) {
      const all = await takeNotices(peer);
      const reg = latestOn<CeremonyDecisionBody>(all, key(REGISTRATION_DECISION), stored.request);
      if (reg?.body.outcome === 'r') {
        peer.attempts.clear(stored.registrant);
        throw ceremonyRefusal('registration-closed', 'RegistrationRequestClosedError');
      }
      const step = latestOn<AssociationDecisionBody>(
        all,
        key(ASSOCIATION_DECISION),
        stored.associationRecord,
      );
      if (step?.body.status === 'r') {
        peer.attempts.clear(stored.registrant);
        throw ceremonyRefusal('association-rejected', 'Error');
      }
      const c =
        step?.body.status === 'c'
          ? all
              .records()
              .find(
                (r): r is Rec<ChallengeBody> =>
                  r.concept === key(ATTESTATION_CHALLENGE) && targets(r, 'of')[0] === step.id,
              )
          : undefined;
      if (c) {
        const r = signed(peer, all, ok, answer(ok.me, c, Date.now()));
        await deposit(peer, network, r);
        await peer.storage.append(r);
        peer.attempts.clear(stored.registrant);
        peer.authPrompts += CEREMONY_PROMPTS.answered;
        return {
          registrantId: stored.registrant,
          associationRequestId: stored.association,
          outcome: 'answered',
          challengeStatus: 'c',
          deviceKeyTag: deviceKeyTag(stored.identity),
          steps: 10,
          ms: ms(began),
        };
      }
      const left = deadline - Date.now();
      if (left <= 0) throw ceremonyRefusal('wait-timeout', 'DecisionWaitStoppedError');
      await sleep(Math.min(READ_DECISION_POLL_MS, left));
    }
  } finally {
    ok.secret.fill(0);
  }
}

/** Upstream's `parseWaitMs`. */
function waitMsOf(v: unknown, min: number, max: number, fallback: number): number {
  if (v === undefined) return fallback;
  if (typeof v !== 'string' || !/^\d{1,7}$/.test(v)) throw voterRefusal('wait-invalid');
  const n = Number(v);
  if (n < min || n > max) throw voterRefusal('wait-invalid');
  return n;
}

interface Reading {
  readonly registrationDecision: string;
  readonly associationDecision: string;
  readonly status: string;
}

const met = (w: WaitFor, r: Reading): boolean =>
  w === 'registered'
    ? r.status === 'registered'
    : w === 'challenge'
      ? r.associationDecision === 'c'
      : w === 'closed'
        ? r.registrationDecision === 'r'
        : r.associationDecision === 'a' ||
          r.associationDecision === 'r' ||
          r.registrationDecision === 'r';

/** Takes the officer's notices from the voter's mailbox, each through the door. */
export async function takeNotices(peer: Peer): Promise<PenLog> {
  const all = await held(peer);
  const door = new Door(peer.storage, { concepts: peer.concepts, directory: directoryOf(all) });
  for (const r of await peer.courier.collect()) await door.arrive(r);
  return held(peer);
}

const latestOn = <B>(
  all: PenLog,
  concept: string,
  target: string | undefined,
): Rec<B> | undefined =>
  target === undefined
    ? undefined
    : all
        .records()
        .filter((r): r is Rec<B> => r.concept === concept && targets(r, 'decides').includes(target))
        .sort((a, b) => b.stamp - a.stamp || (a.id < b.id ? 1 : -1))[0];

/**
 * The decisions on the voter's attempt, as letters, and its status as upstream's voter derives it:
 * `registered` once a device association stands, `pending` once an officer has acted on any of
 * this voter's requests (upstream reads the officer's import on the shared strand; vt's voter
 * learns of it from the officer's first notice, deviation X8), `notRegistered` before.
 */
function readingOf(all: PenLog, last: Staged): Reading {
  const reg = latestOn<CeremonyDecisionBody>(all, key(REGISTRATION_DECISION), last.request);
  const assoc = latestOn<AssociationDecisionBody>(
    all,
    key(ASSOCIATION_DECISION),
    last.associationRecord,
  );
  const me = userIdOf(last.identity);
  const mine = new Set(
    all
      .records()
      .filter(
        (r) =>
          r.author === me &&
          (r.concept === key(REGISTRATION_REQUEST) || r.concept === key(ASSOCIATION_REQUEST)),
      )
      .map((r) => r.id),
  );
  const noticed = all
    .records()
    .some(
      (r) =>
        (r.concept === key(REGISTRATION_DECISION) || r.concept === key(ASSOCIATION_DECISION)) &&
        targets(r, 'decides').some((t) => mine.has(t)),
    );
  return {
    registrationDecision: reg?.body.outcome ?? 'none',
    associationDecision: assoc?.body.status ?? 'none',
    status: registrationStatusOf(all, last.identity, () => noticed),
  };
}

/**
 * Upstream's `resolveRegistrationStatus`, over what this voter holds: `registered` when its device
 * key has a live association with an active registrant, `indeterminate` when an association names
 * a registrant it does not hold or an accepted request has lost its association, and otherwise
 * `pending` once an officer has noticed one of its requests (`noticed`), else `notRegistered`.
 */
export function registrationStatusOf(
  all: PenLog,
  deviceKey: string,
  noticed: () => boolean,
): string {
  const rows = liveAssociations(all).filter((r) => r.body.deviceKey === deviceKey);
  const heads = registrantsOf(all);
  let dangling = false;
  for (const row of rows) {
    const head = heads.get(row.body.registrant);
    if (!head) dangling = true;
    else if (head.body.status === 'a') return 'registered';
  }
  if (rows.length > 0) return dangling ? 'indeterminate' : 'notRegistered';
  const me = userIdOf(deviceKey);
  const accepted = all
    .records()
    .some(
      (r) =>
        r.concept === key(ASSOCIATION_DECISION) &&
        (r.body as AssociationDecisionBody).status === 'a' &&
        all.get(targets(r, 'decides')[0] ?? '')?.author === me,
    );
  if (accepted) return 'indeterminate';
  return noticed() ? 'pending' : 'notRegistered';
}

const sleep = (t: number): Promise<void> => new Promise((r) => setTimeout(r, t));

async function readDecision(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const a = pick(args, ['network', 'waitFor', 'waitMs']);
  const network = networkArg(a);
  let waitFor: WaitFor | undefined;
  if (a.waitFor !== undefined) {
    if (typeof a.waitFor !== 'string' || !(WAIT_FOR as readonly string[]).includes(a.waitFor))
      throw voterRefusal('wait-invalid');
    waitFor = a.waitFor as WaitFor;
  }
  const waitMs = waitMsOf(a.waitMs, 0, READ_DECISION_WAIT_MAX_MS, 0);
  const last = peer.attempts.last();
  await openVoterNetwork(peer, network);
  if (last === null) {
    const key = peer.vault.publicKey();
    const status =
      key === null
        ? 'notRegistered'
        : registrationStatusOf(await takeNotices(peer), key, () => false);
    return { attempt: 'none', status, ms: ms(began) };
  }
  const deadline = Date.now() + waitMs;
  let polls = 0;
  let reading: Reading;
  for (;;) {
    polls++;
    reading = readingOf(await takeNotices(peer), last);
    if (waitFor === undefined || met(waitFor, reading)) break;
    const left = deadline - Date.now();
    if (left <= 0) throw voterRefusal('wait-timeout');
    await sleep(Math.min(READ_DECISION_POLL_MS, left));
  }
  return {
    attempt: 'stored',
    registrantId: last.registrant,
    associationRequestId: last.association,
    ...reading,
    deviceKeyTag: deviceKeyTag(last.identity),
    polls,
    ms: ms(began),
  };
}

export const VOTER_CEREMONY_VERBS: Registry = {
  register,
  'stage-association': stageAssociation,
  'read-decision': readDecision,
  'answer-challenge': answerChallenge,
};
