/**
 * The voter's `eligibility`: whether this voter may vote now, in upstream's arguments, order of
 * checks and answer (`vote-cli` `verbs/voter/receipt-verbs.ts` `runEligibility` over `workflows`
 * `voter/vote-casting.ts` `evaluateVoteEligibility`, read at a8b3835).
 *
 * The checks run in upstream's order: the window is open, every ballot is confirmed, there is a
 * ballot, the selections fit it, this device's key is associated with exactly one approved
 * registrant of the election's authority, and no vote is saved yet. The token is asked for up
 * front, as upstream's call approval asks, but read only for the device check: a closed window
 * answers without opening it. vt keeps no saved vote yet (`cast` comes with the vote track), so
 * nothing is `already-saved`.
 *
 * @module
 */

import { isAbsolute } from 'node:path';
import { performance } from 'node:perf_hooks';

import { targets, type PenLog, type Rec } from '@cosys/meta';

import { BALLOT_PROPOSAL, REGISTRATION_DECISION, key } from '../concepts';
import type { Answer } from '../ctl/protocol';
import type { Peer, Registry } from '../daemon/peer';
import { ballotConfirmation, type BallotProposalBody } from '../election/ballots';
import { seenOf } from '../election/confirm';
import { liveAssociations, registrantsOf } from '../election/registrant';
import { managersOf } from '../election/setup';
import {
  officesOf,
  resolveSelections,
  selectionsForChoiceIndex,
  type QuestionRef,
} from '../election/vote-context';
import { readPrivate } from '../secret-files';
import { requestsOf } from './intake-ceremony';
import { voterRefusal } from './join';
import { held } from './officer';
import { tokenForm } from './registration-policy';
import { approve } from './voter-ceremony';
import {
  NoElection,
  lifecycleOf,
  networkArg,
  openVoterNetwork,
  party,
  pick,
  pickElection,
} from './voter-reads';

/** Upstream's `CHOICE_INDEX_MAX` and `SELECTIONS_FILE_MAX_BYTES`. */
const CHOICE_INDEX_MAX = 63;
const SELECTIONS_FILE_MAX_BYTES = 16_384;

const ms = (began: number): number => Math.round(performance.now() - began);

/** Upstream's `readSelectionsFile`: absolute, private, at most 16 KiB, office id to candidate ids. */
function readSelectionsFile(path: unknown): Record<string, string[]> {
  const invalid = (): never => {
    throw voterRefusal('selections-file-invalid');
  };
  if (typeof path !== 'string' || path.length === 0 || !isAbsolute(path)) return invalid();
  let text: ReturnType<typeof readPrivate>;
  try {
    text = readPrivate(path, SELECTIONS_FILE_MAX_BYTES);
  } catch {
    return invalid();
  }
  if (text === null || typeof text !== 'string') return invalid();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return invalid();
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return invalid();
  const out: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
    if (!Array.isArray(v) || !v.every((x) => typeof x === 'string')) return invalid();
    out[k] = v as string[];
  }
  return out;
}

type Refused = { readonly reason: string; readonly questions?: readonly QuestionRef[] };

/** The registrant this device votes as, or why there is none (upstream's `resolveVotingRegistrant`). */
function votingRegistrant(all: PenLog, authority: string, deviceKey: string): Refused | null {
  const rows = liveAssociations(all).filter((r) => r.body.deviceKey === deviceKey);
  if (rows.length === 0) return { reason: 'not-registered' };
  const mine = new Set(requestsOf(all, authority).map((r) => r.id));
  const heads = registrantsOf(all);
  const ofAuthority = (r: Rec): boolean => {
    const decision = all.get(targets(r, 'enacts')[0] ?? '');
    return (
      decision?.concept === key(REGISTRATION_DECISION) &&
      mine.has(targets(decision, 'decides')[0] ?? '')
    );
  };
  const matches = rows.filter((row) => {
    const head = heads.get(row.body.registrant);
    return head !== undefined && head.body.status === 'a' && ofAuthority(head);
  });
  if (matches.length === 0) return { reason: 'not-registered' };
  if (matches.length > 1) return { reason: 'registration-ambiguous' };
  return null;
}

async function eligibility(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const a = pick(args, ['network', 'choiceIndex', 'selectionsFile', 'tokenFile', 'approvalToken']);
  party(peer);
  const network = networkArg(a);
  if (a.choiceIndex !== undefined && a.selectionsFile !== undefined)
    throw voterRefusal('selection-ambiguous');
  if (
    a.choiceIndex !== undefined &&
    (typeof a.choiceIndex !== 'string' ||
      !/^\d{1,2}$/.test(a.choiceIndex) ||
      Number(a.choiceIndex) > CHOICE_INDEX_MAX)
  )
    throw voterRefusal('choice-index-invalid');
  const fromFile =
    a.selectionsFile === undefined ? undefined : readSelectionsFile(a.selectionsFile);
  tokenForm(a);

  const o = await openVoterNetwork(peer, network);
  const now = Date.now();
  const e = pickElection(o, now);
  if (!e) throw new NoElection();
  const all = await held(peer);
  // Upstream offers a voter only the ballots the officers confirmed.
  const ceb = managersOf(o.log, o.authority, now, 'ceb');
  const records = all.records();
  const ballots = records
    .filter(
      (r): r is Rec<BallotProposalBody> =>
        r.concept === key(BALLOT_PROPOSAL) && r.refs.some((x) => x.target === e.id),
    )
    .map((b) => ({
      b,
      confirmed: ballotConfirmation(b, '', ceb?.threshold ?? 1, seenOf(records, [], b)).confirmed,
    }));
  const confirmed = ballots.filter((x) => x.confirmed).map((x) => x.b.body);
  const offices = officesOf(confirmed);
  const selections =
    fromFile ??
    selectionsForChoiceIndex(offices, a.choiceIndex === undefined ? 0 : Number(a.choiceIndex));

  const lifecycleState = lifecycleOf(e.body.timeline, now);
  const refuse = (r: Refused): Answer => ({
    eligible: false,
    reason: r.reason,
    lifecycleState,
    ms: ms(began),
  });
  if (lifecycleState !== 'Open') return refuse({ reason: 'window-closed' });
  if (ballots.some((x) => !x.confirmed)) return refuse({ reason: 'ballot-unconfirmed' });
  if (confirmed.length === 0) return refuse({ reason: 'no-ballots' });
  const resolved = resolveSelections(offices, selections);
  if (!resolved.ok) return refuse(resolved);
  // The device check is the one step that opens the token.
  const ok = approve(peer, a);
  try {
    const registrant = votingRegistrant(all, o.authority, ok.pub);
    if (registrant !== null) return refuse(registrant);
  } finally {
    ok.secret.fill(0);
  }
  return { eligible: true, ms: ms(began) };
}

export const VOTER_ELIGIBILITY_VERBS: Registry = { eligibility };
