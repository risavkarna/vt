/**
 * The officer's re-association verbs (track 3): `reassociations`, `reassociation-review`,
 * `approve-reassociation` and `reject-reassociation`, in upstream's arguments, refusal codes and
 * answers (`vote-cli` `verbs/officer/registrant-verbs.ts`, over workflows' `continuity-review.ts`
 * and the engine's `reassociation/driver.ts`, read at a8b3835).
 *
 * A review opens the request's evidence with this peer's intake key. A code is matched against the
 * code each approved registration sealed, and counts only where the voter's binding of it verifies
 * against the key that registration carried (upstream's V-3). Identity evidence ranks the approved
 * registrants by the fields they share; the officer names the one to approve. Rows carry ids and
 * counts only, never a registrant's answers.
 *
 * @module
 */

import { bytesToHex, randomBytes } from '@cosys/crypto';
import type { PenLog, Rec } from '@cosys/meta';

import { performance } from 'node:perf_hooks';

import type { Answer } from '../ctl/protocol';
import type { Peer, Registry } from '../daemon/peer';
import { challenge, type AssociationDecisionBody, type Tiers } from '../election/ceremony';
import {
  NOT_APPROVED,
  bindingHolds,
  decideReassociation,
  normalizeCode,
  rankCandidates,
  type Evidence,
  type IdentityField,
  type ReassociationBody,
} from '../election/reassociation';
import { liveAssociations, registrantsOf, type AssociationBody } from '../election/registrant';
import { userIdOf } from '../governance/found';
import { IntakeKeys } from '../intake-keys';
import {
  intakeParty,
  intakeSecret,
  pickIntake,
  requireAuthority,
  requireNetwork,
  resolve,
  write,
} from './intake';
import {
  associationStateOf,
  notify,
  openedOf,
  reassociationsOf,
  requestsOf,
  statusOf,
} from './intake-ceremony';
import { Refusal, verbRefusal } from './refusals';

const APPROVAL = ['tokenFile', 'approvalToken'];
const ID = /^[A-Za-z0-9._:-]{8,128}$/;

const ms = (began: number): number => Math.round(performance.now() - began);

type View = 'code-matched' | 'code-unmatched' | 'code-unverifiable' | 'identity' | 'no-evidence';

interface Review {
  readonly request: Rec<ReassociationBody>;
  readonly status: string;
  readonly evidence: View;
  readonly registrantId: string | undefined;
  readonly candidates: { registrantId: string; matched: string[] }[];
  readonly existingDevices: readonly Rec<AssociationBody>[];
}

/** Upstream's `isReassociationApprovable`. */
const approvable = (r: Review): boolean =>
  r.evidence === 'code-matched' || r.evidence === 'identity';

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

/** Upstream's `identityRecordOf`: the public names and string extras, then the private details. */
function identityRecordOf(t: Tiers): IdentityField[] {
  const pub = t.public as {
    firstName?: unknown;
    lastName?: unknown;
    district?: unknown;
    extraFields?: unknown;
  };
  const out: IdentityField[] = [];
  for (const name of ['firstName', 'lastName', 'district'] as const) {
    const v = pub[name];
    if (typeof v === 'string') out.push({ name, value: v });
  }
  if (pub.extraFields !== null && typeof pub.extraFields === 'object')
    for (const [name, value] of Object.entries(pub.extraFields as Record<string, unknown>))
      if (typeof value === 'string') out.push({ name, value });
  for (const d of t.privateDetails) out.push({ name: d.name, value: String(d.value) });
  return out;
}

/** The authority's approved registrations this peer can open: upstream's `listApprovedRegistrations`. */
function approvedOf(
  all: PenLog,
  authority: string,
  keys: IntakeKeys,
): { registrantId: string; key: string; tiers: Tiers }[] {
  return requestsOf(all, authority)
    .filter((r) => statusOf(all, r) === 'a')
    .flatMap((r) => {
      const tiers = openedOf<Tiers>(keys, r);
      return tiers === null ? [] : [{ registrantId: r.body.registrant, key: r.body.key, tiers }];
    });
}

/** Upstream's `buildReview`, with `chosen` naming the registrant for identity evidence. */
function reviewOf(
  all: PenLog,
  authority: string,
  keys: IntakeKeys,
  request: Rec<ReassociationBody>,
  chosen: string | undefined,
): Review {
  const raw = openedOf<Evidence>(keys, request);
  const approved = approvedOf(all, authority, keys);
  let evidence: View = 'no-evidence';
  let registrantId: string | undefined;
  let candidates: Review['candidates'] = [];
  if (raw?.kind === 'code' && typeof raw.code === 'string') {
    const presented = normalizeCode(raw.code);
    const matched: string[] = [];
    let unverifiable = false;
    for (const reg of approved) {
      const code = reg.tiers.registrationCode;
      if (presented === undefined || code === undefined || normalizeCode(code) !== presented)
        continue;
      if (
        reg.tiers.codeBinding !== undefined &&
        bindingHolds(reg.registrantId, code, reg.tiers.codeBinding, reg.key)
      )
        matched.push(reg.registrantId);
      else unverifiable = true;
    }
    if (matched.length === 1) {
      evidence = 'code-matched';
      registrantId = matched[0];
    } else evidence = matched.length > 1 || unverifiable ? 'code-unverifiable' : 'code-unmatched';
  } else if (raw?.kind === 'identity' && Array.isArray(raw.fields)) {
    evidence = 'identity';
    candidates = rankCandidates(
      raw.fields,
      approved.map((r) => ({ registrantId: r.registrantId, record: identityRecordOf(r.tiers) })),
    );
    registrantId = chosen;
  }
  return {
    request,
    status: associationStateOf(all, request).status,
    evidence,
    registrantId,
    candidates,
    existingDevices:
      registrantId === undefined
        ? []
        : liveAssociations(all).filter((r) => r.body.registrant === registrantId),
  };
}

async function reassociations(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const a = base(peer, args, []);
  const { all, authority } = await resolve(peer, String(a.network), String(a.authority));
  const keys = new IntakeKeys(peer.vault.dir);
  return {
    pending: reassociationsOf(all, authority)
      .filter((q) => associationStateOf(all, q).status === 'p')
      .map((q) => reviewOf(all, authority, keys, q, undefined))
      .map((r) => ({
        requestId: r.request.body.request,
        evidence: r.evidence,
        registrantId: r.registrantId ?? null,
        approvable: approvable(r),
      })),
    ms: ms(began),
  };
}

async function reassociationReview(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const a = base(peer, args, ['request', 'registrant']);
  const requestId = idArg(a, 'request');
  const chosen = a.registrant === undefined ? undefined : idArg(a, 'registrant');
  const { all, authority } = await resolve(peer, String(a.network), String(a.authority));
  const q = reassociationsOf(all, authority).find((r) => r.body.request === requestId);
  if (!q) throw verbRefusal('request-unknown');
  const r = reviewOf(all, authority, new IntakeKeys(peer.vault.dir), q, chosen);
  return {
    requestId,
    status: r.status,
    evidence: r.evidence,
    approvable: approvable(r),
    registrantId: r.registrantId ?? null,
    candidates: r.candidates.length,
    // Ids and match counts only: a candidate's name is the registrant's.
    candidateIds: r.candidates.map((c) => ({
      registrantId: c.registrantId,
      matched: c.matched.length,
    })),
    existingDevices: r.existingDevices.length,
    ms: ms(began),
  };
}

/**
 * Approve or reject, in upstream's order: the arguments, then the token, then the request, its
 * status and (to approve) its evidence. An approval is a `c` step naming the registrant, with the
 * challenge the voter's device must answer; a rejection is an `r` step with upstream's reason.
 */
async function decide(peer: Peer, args: Answer, kind: 'approve' | 'reject'): Promise<Answer> {
  const began = performance.now();
  const a = base(peer, args, ['request', 'registrant', ...APPROVAL]);
  const requestId = idArg(a, 'request');
  const chosen = a.registrant === undefined ? undefined : idArg(a, 'registrant');
  if (kind === 'reject' && chosen !== undefined) throw verbRefusal('bad-arg');
  const secret = intakeSecret(peer, a);
  try {
    const network = String(a.network);
    const { all, authority } = await resolve(peer, network, String(a.authority));
    const q = reassociationsOf(all, authority).find((r) => r.body.request === requestId);
    if (!q) throw verbRefusal('request-unknown');
    const r = reviewOf(all, authority, new IntakeKeys(peer.vault.dir), q, chosen);
    if (r.status !== 'p') throw verbRefusal('not-pending');
    if (kind === 'approve' && !approvable(r)) throw verbRefusal('evidence-insufficient');
    const me = userIdOf(peer.vault.publicKey() ?? '');
    const now = Date.now();
    let out: Rec[];
    if (kind === 'approve') {
      const registrant = r.registrantId;
      // Upstream's workflow throws a plain error here, outside its verb refusals.
      if (registrant === undefined)
        throw new Refusal('Error', 'registrant-unresolved', 'no registrant resolved', ['Error']);
      if (registrantsOf(all).get(registrant)?.body.status !== 'a')
        throw verbRefusal('registrant-not-active');
      const step = decideReassociation(me, q, { status: 'c', refusal: '', registrant }, now);
      out = [
        step,
        challenge(
          me,
          step as unknown as Rec<AssociationDecisionBody>,
          bytesToHex(randomBytes(32)),
          now,
        ),
      ];
    } else {
      out = [
        decideReassociation(me, q, { status: 'r', refusal: NOT_APPROVED, registrant: '' }, now),
      ];
    }
    const signed = await write(peer, all, me, secret, out);
    await notify(peer, network, q.author, signed);
    return {
      requestId,
      decision: kind,
      outcome: kind === 'approve' ? 'awaiting-device-attestation' : null,
      ms: ms(began),
    };
  } finally {
    secret.fill(0);
  }
}

export const REASSOCIATION_VERBS: Registry = {
  reassociations,
  'reassociation-review': reassociationReview,
  'approve-reassociation': (peer, args) => decide(peer, args, 'approve'),
  'reject-reassociation': (peer, args) => decide(peer, args, 'reject'),
};
