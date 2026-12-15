/**
 * The voter's `eligibility`: whether this voter may vote now, in upstream's arguments, order of
 * checks and answer (`vote-cli` `verbs/voter/receipt-verbs.ts` `runEligibility` over `workflows`
 * `voter/vote-casting.ts` `evaluateVoteEligibility`, read at a8b3835).
 *
 * The checks run in upstream's order: the window is open, every ballot is confirmed, there is a
 * ballot, the selections fit it, this device's key is associated with exactly one approved
 * registrant of the election's authority, and no vote is saved yet for this revision. The token
 * is asked for up front, as upstream's call approval asks, but never opened: the device check
 * reads the public key. `cast` (`vote.ts`) runs the same checks.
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
import { loadVote, peerDirOf } from '../election/saved-vote';
import { managersOf, type ElectionProposalBody } from '../election/setup';
import {
  officesOf,
  resolveSelections,
  selectionsForChoiceIndex,
  type Office,
  type QuestionRef,
} from '../election/vote-context';
import { readPrivate } from '../secret-files';
import { requestsOf } from './intake-ceremony';
import { voterRefusal } from './join';
import { held } from './officer';
import { tokenForm } from './registration-policy';
import {
  NoElection,
  lifecycleOf,
  type LifecycleState,
  type Opened,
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
export function readSelectionsFile(path: unknown): Record<string, string[]> {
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
function votingRegistrant(
  all: PenLog,
  authority: string,
  deviceKey: string,
): { readonly registrant: string } | Refused {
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
  return { registrant: matches[0]!.body.registrant };
}

/** What a voter's peer reads of the current election before a vote (upstream's `VoteContext`). */
export interface VoteContext {
  readonly election: Rec<ElectionProposalBody>;
  readonly electionId: string;
  readonly revision: number;
  readonly offices: readonly Office[];
  readonly lifecycleState: LifecycleState;
  readonly all: PenLog;
  readonly authority: string;
  readonly ballots: readonly { readonly body: BallotProposalBody; readonly confirmed: boolean }[];
}

/** Upstream's `readVoteContext`: the election the voter's peer picks, its confirmed ballots and its stage. */
export async function readVoteContext(peer: Peer, o: Opened, now: number): Promise<VoteContext> {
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
      body: b.body,
      confirmed: ballotConfirmation(b, '', ceb?.threshold ?? 1, seenOf(records, [], b)).confirmed,
    }));
  return {
    election: e,
    electionId: e.body.election,
    // vt's revisions stay private drafts (deviation X9), so the voter sees revision 0.
    revision: 0,
    offices: officesOf(ballots.filter((x) => x.confirmed).map((x) => x.body)),
    lifecycleState: lifecycleOf(e.body.timeline, now),
    all,
    authority: o.authority,
    ballots,
  };
}

export type Verdict =
  | {
      readonly eligible: true;
      readonly registrant: string;
      /** This device's public key, which signs the vote. */
      readonly deviceKey: string;
      readonly replacesStale: boolean;
    }
  | (Refused & { readonly eligible: false });

/**
 * Upstream's `evaluateVoteEligibility`, in its order: the window is open, every ballot is confirmed,
 * there is a ballot, the selections fit it, this device's key is associated with exactly one
 * approved registrant of the election's authority, and no vote is saved for this revision. The
 * device check reads the public key alone, as upstream's producer does, so eligibility opens no
 * key and asks for no prompt. A stale vote (an earlier revision) does not refuse.
 */
export function evaluate(
  peer: Peer,
  c: VoteContext,
  selections: Readonly<Record<string, unknown>>,
): Verdict {
  const no = (r: Refused): Verdict => ({ eligible: false, ...r });
  if (c.lifecycleState !== 'Open') return no({ reason: 'window-closed' });
  if (c.ballots.some((x) => !x.confirmed)) return no({ reason: 'ballot-unconfirmed' });
  if (c.ballots.length === 0) return no({ reason: 'no-ballots' });
  const resolved = resolveSelections(c.offices, selections);
  if (!resolved.ok) return no(resolved);
  const pub = peer.vault.publicKey();
  if (pub === null) throw voterRefusal('identity-absent');
  const voting = votingRegistrant(c.all, c.authority, pub);
  if ('reason' in voting) return no(voting);
  const saved = loadVote(peerDirOf(peer), c.electionId, c.revision);
  if (saved.kind === 'saved' || saved.kind === 'unreadable') return no({ reason: 'already-saved' });
  return {
    eligible: true,
    registrant: voting.registrant,
    deviceKey: pub,
    replacesStale: saved.kind === 'stale',
  };
}

/** The selections a call names: its file, or its choice index (default 0). */
export const selectionsOf = (
  c: VoteContext,
  fromFile: Record<string, string[]> | undefined,
  choiceIndex: unknown,
): Record<string, string[]> =>
  fromFile ??
  selectionsForChoiceIndex(c.offices, choiceIndex === undefined ? 0 : Number(choiceIndex));

/** Upstream's choice-index check: one or two digits, at most 63. */
export function checkChoiceIndex(a: Answer): void {
  if (a.choiceIndex !== undefined && a.selectionsFile !== undefined)
    throw voterRefusal('selection-ambiguous');
  if (
    a.choiceIndex !== undefined &&
    (typeof a.choiceIndex !== 'string' ||
      !/^\d{1,2}$/.test(a.choiceIndex) ||
      Number(a.choiceIndex) > CHOICE_INDEX_MAX)
  )
    throw voterRefusal('choice-index-invalid');
}

async function eligibility(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const a = pick(args, ['network', 'choiceIndex', 'selectionsFile', 'tokenFile', 'approvalToken']);
  party(peer);
  const network = networkArg(a);
  checkChoiceIndex(a);
  const fromFile =
    a.selectionsFile === undefined ? undefined : readSelectionsFile(a.selectionsFile);
  tokenForm(a);

  const o = await openVoterNetwork(peer, network);
  const c = await readVoteContext(peer, o, Date.now());
  const v = evaluate(peer, c, selectionsOf(c, fromFile, a.choiceIndex));
  if (!v.eligible)
    return { eligible: false, reason: v.reason, lifecycleState: c.lifecycleState, ms: ms(began) };
  return { eligible: true, ms: ms(began) };
}

export const VOTER_ELIGIBILITY_VERBS: Registry = { eligibility };
