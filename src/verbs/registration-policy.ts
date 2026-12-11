/**
 * The officer's registration policy verbs (plan track 3, first slice): `registration-policy`,
 * `set-registration-field`, `remove-registration-field`, `use-default-registration-fields`,
 * `set-disclosure-policy`, `remove-disclosure-policy`, `set-attestation-policy` and
 * `remove-attestation-policy`, with upstream's arguments, refusal codes and answers (`vote-cli`
 * `election-config-verbs.ts` over `@votetorrent/workflows/authority` `registration-policy.ts`, read
 * at a8b3835).
 *
 * Every write checks in upstream's order: the allowed keys, the party, `--confirm`, its own
 * arguments, the approval token's form, the election, then the confirmation gate on a fresh read
 * of the policy (registrants exist or registration is still open), then the token itself. Each
 * record is validated as a replica validates it before the store takes any (`src/election/policy.ts`
 * says what each write is). `signatures` counts the records signed, as upstream counts each row's
 * signature; the default questions are one batch and one signature, as upstream batches them.
 *
 * Open against upstream: an `approvalToken` given by value, and registrants (`rosterNonEmpty`), an
 * input of the confirmation gate that is empty until the registrant engine writes them.
 *
 * @module
 */

import { isAbsolute } from 'node:path';

import type { PenLog, Rec } from '@cosys/meta';

import { BALLOT_PROPOSAL, key } from '../concepts';
import { VerbError, type Answer, type ErrorView } from '../ctl/protocol';
import type { Peer, Registry } from '../daemon/peer';
import type { BallotProposalBody } from '../election/ballots';
import { userIdOf } from '../governance/found';
import {
  AUDIENCES,
  addDisclosure,
  addField,
  named,
  policyOf,
  proposalOf,
  reconcile,
  retract,
  setAttestation,
  type Audience,
  type PolicyView,
} from '../election/policy';
import {
  DEFAULT_QUESTIONS,
  REQUIREMENTS,
  TIERS,
  defaultQuestions,
  electionsOf,
  managersOf,
  type ElectionProposalBody,
  type Requirement,
  type Tier,
} from '../election/setup';
import { Signer } from '../signing';
import { validate } from '../validation';
import { TokenRefused } from '../vault';
import { directoryOf, held, openOfficerNetwork } from './officer';
import { Refusal, verbRefusal } from './refusals';

const PRODUCTION_PARTY = 'votetorrent';
const ELECTION_ID = /^[A-Za-z0-9._-]{1,128}$/;
const FIELD = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const APPROVAL_ARGS = ['tokenFile', 'approvalToken'];

const approvalRefusal = (code: string): Refusal =>
  new Refusal('ApprovalRefusal', code, `approval refused (${code})`);

/** An engine's own error, which upstream answers with its message and no code. */
class EngineError extends VerbError {
  constructor(readonly text: string) {
    super('Error', '');
  }
  override view(): ErrorView {
    return { name: 'Error', message: this.text, chain: ['Error'] };
  }
}

/** Upstream's `pickArgs`: every key allowed, the colocation label dropped. */
function pick(args: Answer, allowed: readonly string[]): Answer {
  const a = Object.fromEntries(Object.entries(args).filter(([k]) => k !== 'peer'));
  if (Object.keys(a).some((k) => !allowed.includes(k))) throw verbRefusal('bad-arg');
  return a;
}

function party(peer: Peer): void {
  const p = peer.info.party.trim();
  if (p === '') throw verbRefusal('party-missing');
  if (p.toLowerCase() === PRODUCTION_PARTY) throw verbRefusal('production-party');
}

interface Opened {
  readonly proposal: Rec<ElectionProposalBody>;
  readonly all: PenLog;
  readonly now: number;
}

/** Upstream's `openElection`: a well-formed id, the network, and an election current in it. */
async function openElection(peer: Peer, network: unknown, election: unknown): Promise<Opened> {
  if (typeof election !== 'string' || !ELECTION_ID.test(election))
    throw verbRefusal('election-required');
  const { net, log } = await openOfficerNetwork(peer, { network });
  const authority = String((net.body as Readonly<Record<string, unknown>>).authority);
  const now = Date.now();
  const managers = managersOf(log, authority, now);
  const current = electionsOf(log, authority, managers?.threshold ?? 1, now).current;
  if (!current.some((e) => e.id === election)) throw verbRefusal('election-unknown');
  const all = await held(peer);
  const proposal = proposalOf(all, election);
  if (!proposal) throw verbRefusal('election-unknown');
  return { proposal, all, now };
}

/** Upstream's `policyNeedsConfirmation`: registrants exist, or registration is still open. */
const needsConfirmation = (o: Opened): boolean =>
  rosterNonEmpty() || o.now < o.proposal.body.timeline.registrationEnds;
/** Registrants come with the registrant engine; an election has none before it. */
const rosterNonEmpty = (): boolean => false;

/** The token's form, as upstream's `withCallApproval` checks it before the work. */
export function tokenForm(a: Answer): string {
  const hasFile = Object.hasOwn(a, 'tokenFile');
  const hasToken = Object.hasOwn(a, 'approvalToken');
  if (!hasFile && !hasToken) throw approvalRefusal('token-absent');
  if (hasFile && hasToken) throw approvalRefusal('token-ambiguous');
  if (hasToken) throw approvalRefusal('token-refused'); // open: a token by value
  if (typeof a.tokenFile !== 'string' || !isAbsolute(a.tokenFile))
    throw approvalRefusal('token-file-not-absolute');
  return a.tokenFile;
}

interface Op {
  readonly view: PolicyView;
  readonly proposal: Rec<ElectionProposalBody>;
  readonly me: string;
  readonly now: number;
}
interface Done {
  readonly records: readonly Rec[];
  readonly answer: Answer;
  /** Signatures, when the records are not signed one each (a batch). */
  readonly signatures?: number;
}

/** The common body of every policy write. */
async function policyWrite(
  peer: Peer,
  args: Answer,
  extra: readonly string[],
  check: (a: Answer) => void,
  op: (a: Answer, o: Op) => Done,
): Promise<Answer> {
  const began = performance.now();
  const a = pick(args, ['network', 'election', 'confirm', ...extra, ...APPROVAL_ARGS]);
  party(peer);
  if (a.confirm !== undefined && a.confirm !== true) throw verbRefusal('bad-arg');
  check(a);
  const tokenFile = tokenForm(a);
  const opened = await openElection(peer, a.network, a.election);
  if (needsConfirmation(opened) && a.confirm !== true) throw verbRefusal('confirmation-required');
  if (peer.vault.publicKey() !== null) peer.authPrompts++;
  let secret: Uint8Array;
  try {
    ({ secret } = peer.vault.key(tokenFile));
  } catch (e) {
    // Upstream's officer signer refuses a token it cannot use as a plain verb refusal.
    if (e instanceof TokenRefused) throw verbRefusal('token-refused');
    throw e;
  }
  try {
    const me = userIdOf(peer.vault.publicKey() ?? '');
    const { proposal, now } = opened;
    const done = op(a, { view: policyOf(opened.all, proposal.body.election), proposal, me, now });
    const signer = new Signer(me, 'person', secret);
    const signed = done.records.map((r) => signer.sign(r));
    let all = opened.all;
    const at = { concepts: peer.concepts, directory: directoryOf(all) };
    // Every record is checked before any is written, so a change is all written or none is.
    for (const r of signed) {
      if (validate(r, all, at) !== 'valid') throw verbRefusal('policy-invalid');
      all = all.append(r);
    }
    for (const r of signed) await peer.storage.append(r);
    return {
      electionId: proposal.body.election,
      ...done.answer,
      signatures: done.signatures ?? signed.length,
      ms: Math.round(performance.now() - began),
    };
  } finally {
    secret.fill(0);
  }
}

const fieldArg = (a: Answer): string => {
  if (typeof a.field !== 'string' || !FIELD.test(a.field)) throw verbRefusal('field-required');
  return a.field;
};

async function registrationPolicy(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const a = pick(args, ['network', 'election']);
  party(peer);
  const opened = await openElection(peer, a.network, a.election);
  const view = policyOf(opened.all, opened.proposal.body.election);
  const issues = reconcile(view);
  return {
    electionId: opened.proposal.body.election,
    fields: view.fields.map((f) => ({
      fieldName: f.body.fieldName,
      tier: f.body.tier,
      requirement: f.body.requirement,
    })),
    disclosures: view.disclosures.map((d) => ({
      fieldName: d.body.fieldName,
      audience: d.body.audience,
    })),
    attestationRequired: view.attestation ? view.attestation.body.attestationRequired : null,
    hasDistrictedBallot: opened.all
      .records()
      .some(
        (r) =>
          r.concept === key(BALLOT_PROPOSAL) &&
          (r.body as BallotProposalBody).election === opened.proposal.body.election &&
          (r.body as BallotProposalBody).districts.length > 0,
      ),
    needsConfirmation: needsConfirmation(opened),
    issues: {
      orphanDisclosures: issues.orphanDisclosures.map((i) => ({ ...i })),
      audienceLessSelectiveFields: [...issues.audienceLessSelectiveFields],
    },
    ms: Math.round(performance.now() - began),
  };
}

const setRegistrationField = (peer: Peer, args: Answer): Promise<Answer> =>
  policyWrite(
    peer,
    args,
    ['field', 'tier', 'requirement'],
    (a) => {
      fieldArg(a);
      if (!TIERS.includes(a.tier as Tier)) throw verbRefusal('tier-invalid');
      if (!REQUIREMENTS.includes(a.requirement as Requirement))
        throw verbRefusal('requirement-invalid');
    },
    (a, { view, proposal, me, now }) => {
      const fieldName = fieldArg(a);
      const existing = named(view.fields, fieldName);
      const q = { fieldName, tier: a.tier as Tier, requirement: a.requirement as Requirement };
      return {
        records: [
          ...(existing ? [retract(me, existing, now)] : []),
          addField(me, proposal, q, now),
        ],
        answer: { field: fieldName, mode: existing ? 'changed' : 'added' },
      };
    },
  );

const removeRegistrationField = (peer: Peer, args: Answer): Promise<Answer> =>
  policyWrite(
    peer,
    args,
    ['field'],
    (a) => void fieldArg(a),
    (a, { view, me, now }) => {
      const stored = named(view.fields, fieldArg(a));
      if (!stored) throw verbRefusal('field-unknown');
      return { records: [retract(me, stored, now)], answer: { removed: stored.body.fieldName } };
    },
  );

const useDefaultRegistrationFields = (peer: Peer, args: Answer): Promise<Answer> =>
  policyWrite(
    peer,
    args,
    [],
    () => undefined,
    (_a, { view, proposal, me, now }) => {
      if (view.fields.length > 0) throw verbRefusal('fields-present');
      return {
        records: defaultQuestions(me, proposal, now),
        // Upstream batches the questions' digests under one signature.
        signatures: 1,
        answer: {
          applied: true,
          fields: DEFAULT_QUESTIONS.map((q) => q.fieldName).sort((x, y) =>
            x < y ? -1 : x > y ? 1 : 0,
          ),
        },
      };
    },
  );

const setDisclosurePolicy = (peer: Peer, args: Answer): Promise<Answer> =>
  policyWrite(
    peer,
    args,
    ['field', 'audience'],
    (a) => {
      fieldArg(a);
      if (!AUDIENCES.includes(a.audience as Audience)) throw verbRefusal('audience-invalid');
    },
    (a, { view, proposal, me, now }) => {
      const fieldName = fieldArg(a);
      const stored = named(view.disclosures, fieldName);
      return {
        records: [
          ...(stored ? [retract(me, stored, now)] : []),
          addDisclosure(me, proposal, fieldName, a.audience as Audience, now),
        ],
        answer: { field: a.field, audience: a.audience },
      };
    },
  );

const removeDisclosurePolicy = (peer: Peer, args: Answer): Promise<Answer> =>
  policyWrite(
    peer,
    args,
    ['field'],
    (a) => void fieldArg(a),
    (a, { view, me, now }) => {
      // An absent disclosure is already removed: upstream answers so, with nothing signed.
      const stored = named(view.disclosures, fieldArg(a));
      return {
        records: stored ? [retract(me, stored, now)] : [],
        answer: { field: a.field, removed: stored !== undefined },
      };
    },
  );

const setAttestationPolicy = (peer: Peer, args: Answer): Promise<Answer> =>
  policyWrite(
    peer,
    args,
    ['required'],
    (a) => {
      if (a.required !== 'true' && a.required !== 'false') throw verbRefusal('required-invalid');
    },
    (a, { view, proposal, me, now }) => ({
      records: [setAttestation(me, proposal, a.required === 'true', view.attestation, now)],
      answer: { attestationRequired: a.required === 'true' },
    }),
  );

const removeAttestationPolicy = (peer: Peer, args: Answer): Promise<Answer> =>
  policyWrite(
    peer,
    args,
    [],
    () => undefined,
    (_a, { view, proposal, me, now }) => {
      if (!view.attestation) {
        const m = 'removeElectionAttestationPolicy';
        throw new EngineError(
          `RegistrationEngine.${m}: ${m}: ElectionAttestationPolicy not found for electionId=${proposal.body.election}`,
        );
      }
      return {
        records: [retract(me, view.attestation, now)],
        answer: { attestationRequired: null },
      };
    },
  );

export const REGISTRATION_POLICY_VERBS: Registry = {
  'registration-policy': registrationPolicy,
  'set-registration-field': setRegistrationField,
  'remove-registration-field': removeRegistrationField,
  'use-default-registration-fields': useDefaultRegistrationFields,
  'set-disclosure-policy': setDisclosurePolicy,
  'remove-disclosure-policy': removeDisclosurePolicy,
  'set-attestation-policy': setAttestationPolicy,
  'remove-attestation-policy': removeAttestationPolicy,
};
