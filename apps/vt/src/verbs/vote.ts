/**
 * The voter's `cast` and `receipt` (plan 2.2, track 5), with upstream's arguments, refusals and
 * answers (`vote-cli` `verbs/voter/cast.ts` `runCast` and `verbs/voter/receipt-verbs.ts`
 * `runReceipt`, over `workflows` `voter/vote-casting.ts` `castVote`, read at a8b3835).
 *
 * `cast` runs eligibility's checks (`voter-eligibility.ts`), builds one vote per confirmed ballot
 * with a fresh nonce, signs it with this device's key, seals it under the approval token and saves
 * it on this peer (`election/saved-vote.ts`). The choices alone, with no nonce and no signature, go
 * to a new private file in `secrets/` whose path the answer gives, as upstream writes its choice
 * file. Nothing of the vote leaves the peer (law C6, rule 6 of `AGENTS.md`): it is no record of
 * any concept and no courier reads it. `send` pools it later.
 *
 * `receipt` reads the saved vote back with the token and writes its choices to the file the call
 * names. Like upstream, it reads the token three times in a cast (sign, seal, read back) and once in
 * a receipt, and counts one approval prompt per cast.
 *
 * Laws: E3 (each version of a saved vote is a file made once, never written again), F2 and C6 (the
 * vote stays on the voter's peer), H6 (the vote is signed by the device key the registrant's
 * association names), H7 (no answer carries a key, a nonce or the choices).
 *
 * @module
 */

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';

import type { Answer } from '../ctl/protocol';
import type { Peer, Registry } from '../daemon/peer';
import {
  VoteExists,
  loadVote,
  peerDirOf,
  projection,
  revealVote,
  saveVote,
  signVote,
  voteNonce,
  type VoteRecord,
} from '../election/saved-vote';
import type { Office } from '../election/vote-context';
import { SecretFileRefused, writeSecret } from '../secret-files';
import { TokenRefused } from '../vault';
import { voterRefusal } from './join';
import { approve } from './voter-ceremony';
import { tokenForm } from './registration-policy';
import { networkVerbError } from './refusals';
import {
  checkChoiceIndex,
  evaluate,
  readSelectionsFile,
  readVoteContext,
  selectionsOf,
} from './voter-eligibility';
import { NoElection, networkArg, openVoterNetwork, party, pick } from './voter-reads';

const ELECTION_ID = /^[A-Za-z0-9._-]{1,128}$/;
const APPROVAL = ['tokenFile', 'approvalToken'];

const ms = (began: number): number => Math.round(performance.now() - began);

/** Upstream's `requireElectionArg`: absent is `election-required`, any other shape `bad-arg`. */
function electionArg(a: Answer): string {
  const v = a['election'];
  if (typeof v !== 'string' || v.length === 0) throw voterRefusal('election-required');
  if (!ELECTION_ID.test(v)) throw voterRefusal('bad-arg');
  return v;
}

/** Upstream's choice file: `<secrets>/vote-choice-<election id>.json`, the whole id. */
const choiceFile = (peer: Peer, electionId: string): string =>
  join(peer.secretsDir, `vote-choice-${electionId}.json`);

/** One ballot's votes: each office's chosen option codes, by question, in the ballot's order. */
function votesOf(
  offices: readonly Office[],
  selections: Readonly<Record<string, readonly string[]>>,
): Omit<VoteRecord['votes'][number], 'nonce'>[] {
  const byBallot = new Map<string, { questionCode: string; optionCodes: string[] }[]>();
  for (const o of offices) {
    const chosen = (selections[o.id] ?? [])
      .map((id) => o.candidates.find((c) => c.id === id)?.optionCode)
      .filter((x): x is string => x !== undefined);
    const answers = byBallot.get(o.ballotId) ?? [];
    answers.push({ questionCode: o.questionCode, optionCodes: chosen });
    byBallot.set(o.ballotId, answers);
  }
  return [...byBallot].map(([ballotId, answers]) => ({ ballotId, answers }));
}

async function cast(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const a = pick(args, ['network', 'election', 'choiceIndex', 'selectionsFile', ...APPROVAL]);
  party(peer);
  const network = networkArg(a);
  const electionId = electionArg(a);
  checkChoiceIndex(a);
  const fromFile =
    a.selectionsFile === undefined ? undefined : readSelectionsFile(a.selectionsFile);
  const choicePath = choiceFile(peer, electionId);
  if (existsSync(choicePath)) throw voterRefusal('choice-file-exists');
  tokenForm(a);

  const o = await openVoterNetwork(peer, network);
  const promptsBefore = peer.authPrompts;
  let c: Awaited<ReturnType<typeof readVoteContext>>;
  try {
    c = await readVoteContext(peer, o, Date.now());
  } catch (e) {
    if (e instanceof NoElection) throw voterRefusal('no-election');
    throw e;
  }
  if (c.electionId !== electionId) throw voterRefusal('election-mismatch');
  const selections = selectionsOf(c, fromFile, a.choiceIndex);
  const tCast = performance.now();
  const v = evaluate(peer, c, selections);
  if (!v.eligible) throw voterRefusal(`ineligible:${v.reason}`);
  // The vote is signed with the device key, opened with the token: one prompt, one token read.
  const ok = approve(peer, a);
  let tokenReads = 1;
  const token = tokenForm(a);
  let record: VoteRecord;
  try {
    if (ok.pub !== v.deviceKey) throw voterRefusal('identity-absent');
    record = signVote(
      {
        v: 1,
        electionId,
        electionRevision: c.revision,
        savedAt: new Date().toISOString(),
        votes: votesOf(c.offices, selections).map((x) => ({ ...x, nonce: voteNonce() })),
        voter: { registrantId: v.registrant, deviceKey: v.deviceKey },
      },
      ok.secret,
    );
  } finally {
    ok.secret.fill(0);
  }
  try {
    tokenReads++;
    saveVote(peerDirOf(peer), peer.vault, token, record);
  } catch (e) {
    if (e instanceof VoteExists) throw voterRefusal('ineligible:already-saved');
    if (e instanceof TokenRefused) throw voterRefusal('seal:token-refused');
    throw e;
  }
  const castMs = ms(tCast);

  const tReveal = performance.now();
  const saved = loadVote(peerDirOf(peer), electionId, c.revision);
  if (saved.kind !== 'saved') throw voterRefusal('choice-unreadable');
  let text: string;
  try {
    tokenReads++;
    text = projection(revealVote(peer.vault, token, electionId, saved.box));
  } catch {
    throw voterRefusal('choice-unreadable');
  }
  const revealMs = ms(tReveal);
  // Upstream's `createPrivateFileOnce`: a new 0600 file in the peer's own `secrets/`.
  mkdirSync(peer.secretsDir, { recursive: true, mode: 0o700 });
  try {
    writeFileSync(choicePath, `${text}\n`, { mode: 0o600, flag: 'wx' });
  } catch (e) {
    if ((e as { code?: unknown }).code === 'EEXIST') throw voterRefusal('choice-file-exists');
    throw e;
  }
  return {
    electionId,
    electionRevision: record.electionRevision,
    ballots: record.votes.map((x) => x.ballotId),
    savedAt: record.savedAt,
    replacedStale: v.replacesStale,
    choiceFile: choicePath,
    castUnwraps: peer.authPrompts - promptsBefore,
    tokenReads,
    castMs,
    revealMs,
    ms: ms(began),
  };
}

async function receipt(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const a = pick(args, ['network', 'election', 'outFile', ...APPROVAL]);
  party(peer);
  const network = networkArg(a);
  if (typeof a.election !== 'string' || !ELECTION_ID.test(a.election))
    throw voterRefusal('election-required');
  if (typeof a.outFile !== 'string') throw voterRefusal('out-file-required');
  const electionId = a.election;
  const outFile = a.outFile;
  tokenForm(a);

  const o = await openVoterNetwork(peer, network);
  // The current revision decides saved against stale; an unreadable election leaves it unknown.
  let revision: number | null = null;
  try {
    const c = await readVoteContext(peer, o, Date.now());
    if (c.electionId === electionId) revision = c.revision;
  } catch {
    revision = null;
  }
  const saved = loadVote(peerDirOf(peer), electionId, revision);
  if (saved.kind !== 'saved' && saved.kind !== 'stale')
    return { electionId, state: saved.kind, ms: ms(began) };
  const token = tokenForm(a);
  let record: VoteRecord;
  try {
    record = revealVote(peer.vault, token, electionId, saved.box);
  } catch {
    return { electionId, state: saved.kind, reveal: 'failed', ms: ms(began) };
  }
  try {
    writeSecret(outFile, projection(record));
  } catch (e) {
    if (e instanceof SecretFileRefused) throw networkVerbError(e.code);
    throw e;
  }
  return {
    electionId,
    state: saved.kind,
    reveal: 'ok',
    ballots: record.votes.length,
    outFile,
    ms: ms(began),
  };
}

export const VOTE_VERBS: Registry = { cast, receipt };
