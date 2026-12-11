/**
 * The officer's signature tasks (plan 2.2): `task-sign` and `tasks`, with upstream's arguments,
 * refusal order and answer fields (`vote-cli` `task-sign.ts` and `tasks.ts`, `workflows`
 * `signature-task.ts`, read at a8b3835), for the tasks this daemon opens: a ballot's confirmation.
 *
 * A ballot submitted at a `ceb` threshold of 1 leaves its submitter one open task; above it, each
 * other `ceb` officer has one. `task-sign` signs it through the ballot's signing session
 * (`src/election/confirm.ts`), opening the session if none is open; with `--reject` it closes the
 * officer's task without the token, which upstream writes unsigned and vt keeps as a private draft
 * (deviation X9). `tasks` lists the officer's open tasks, each named by a key `task-sign --task`
 * takes.
 *
 * Open against upstream: other kinds of task (an administration change above a `rad` threshold of
 * 1, registrations), and `tasks --authority`'s device-change requests.
 *
 * @module
 */

import { sha256Hex } from '@cosys/crypto';
import type { PenLog, Rec } from '@cosys/meta';

import { BALLOT_PROPOSAL, ELECTION_PROPOSAL, key } from '../concepts';
import type { Answer } from '../ctl/protocol';
import type { Peer, Registry } from '../daemon/peer';
import { ballotConfirmation, type BallotProposalBody } from '../election/ballots';
import { seenOf, signBallot } from '../election/confirm';
import { rejectionDraft } from '../election/drafts';
import { electionsOf, managersOf, type ElectionProposalBody } from '../election/setup';
import { currentAdmin } from '../governance/admin';
import { Signer } from '../signing';
import { validate } from '../validation';
import { TokenRefused } from '../vault';
import { approvalFile, currentElection, party, pick } from './elections';
import { directoryOf, held, openOfficerNetwork } from './officer';
import { tokenRefused, verbRefusal } from './refusals';

type Json = Readonly<Record<string, unknown>>;

const TOKEN_ARGS = ['tokenFile', 'approvalToken'];
const BALLOT_ID = /^[A-Za-z0-9._-]{1,80}$/;
const WAIT = /^\d{1,6}$/;
const MAX_WAIT_MS = 600000;
const POLL_MS = 1000;
/** Upstream's `SIGNATURE_TASK_KEY_RE`. */
const TASK_KEY = /^[a-z][a-z-]{0,31}-[0-9a-f]{16}$/;

/** One open confirmation task of this officer's. */
interface Task {
  readonly key: string;
  readonly ballot: Rec<BallotProposalBody>;
  readonly election: Rec<ElectionProposalBody>;
  readonly threshold: number;
  readonly signatures: number;
  readonly openTasks: number;
}

/** A task's key: its kind, then the first 16 hex digits of a hash of what it signs. */
const taskKey = (ballot: Rec): string =>
  `ballot-${sha256Hex(new TextEncoder().encode(ballot.id)).slice(0, 16)}`;

/** The officer's open ballot tasks on the authority's current elections. */
async function openTasks(peer: Peer, log: PenLog, authority: string, me: string): Promise<Task[]> {
  const now = Date.now();
  const all = (await held(peer)).records();
  const drafts = await peer.drafts.log();
  const ceb = managersOf(log, authority, now, 'ceb');
  const threshold = ceb?.threshold ?? 1;
  const current = new Set(
    electionsOf(log, authority, managersOf(log, authority, now)?.threshold ?? 1, now).current.map(
      (e) => e.id,
    ),
  );
  const elections = all.filter(
    (r): r is Rec<ElectionProposalBody> =>
      r.concept === key(ELECTION_PROPOSAL) &&
      (r.body as ElectionProposalBody).authority === authority &&
      current.has((r.body as ElectionProposalBody).election),
  );
  const tasks: Task[] = [];
  for (const election of elections)
    for (const ballot of all.filter(
      (r): r is Rec<BallotProposalBody> =>
        r.concept === key(BALLOT_PROPOSAL) && r.refs.some((x) => x.target === election.id),
    )) {
      const seen = seenOf(all, drafts, ballot);
      if (!ballotConfirmation(ballot, me, threshold, seen).ownTaskOpen) continue;
      const signers = seen.signers ?? [];
      const holders = ceb?.officers ?? [];
      const open = (
        threshold === 1 ? [ballot.author] : holders.filter((u) => u !== ballot.author)
      ).filter((u) => !signers.includes(u) && !(seen.rejected ?? []).includes(u)).length;
      tasks.push({
        key: taskKey(ballot),
        ballot,
        election,
        threshold,
        signatures: signers.length,
        openTasks: open,
      });
    }
  return tasks.sort((a, b) => a.ballot.stamp - b.ballot.stamp || (a.key < b.key ? -1 : 1));
}

/** Upstream's `awaitTask`: the task, polled for up to `waitMs`, or `no-task`. */
async function awaitTask(
  find: () => Promise<Task | undefined>,
  waitMs: number,
): Promise<{ task: Task; waited: number }> {
  const started = Date.now();
  for (;;) {
    const task = await find();
    const waited = Date.now() - started;
    if (task !== undefined) return { task, waited };
    if (waited >= waitMs) throw verbRefusal('no-task');
    await new Promise((r) => setTimeout(r, Math.min(POLL_MS, waitMs - waited)));
  }
}

function waitOf(a: Json): number {
  const text = a.waitMs === undefined ? '0' : a.waitMs;
  if (typeof text !== 'string' || !WAIT.test(text) || Number(text) > MAX_WAIT_MS)
    throw verbRefusal('wait-invalid');
  return Number(text);
}

/** Signs or rejects a task, and reads its ballot back as upstream's `readBallotConfirmation` does. */
async function complete(
  peer: Peer,
  log: PenLog,
  authority: string,
  me: string,
  task: Task,
  tokenFile: string | undefined,
): Promise<{
  confirmed: boolean;
  signatures: number;
  digestMs: number | null;
  completeMs: number;
}> {
  const view = async (): Promise<boolean> =>
    ballotConfirmation(
      task.ballot,
      me,
      task.threshold,
      seenOf((await held(peer)).records(), await peer.drafts.log(), task.ballot),
    ).confirmed;
  if (tokenFile === undefined) {
    const c0 = performance.now();
    await peer.drafts.append(rejectionDraft(me, task.ballot, Date.now()));
    const completeMs = Math.round(performance.now() - c0);
    return { confirmed: await view(), signatures: 0, digestMs: null, completeMs };
  }
  // Upstream's signer preflight opens the key, and its signature opens it again.
  if (peer.vault.publicKey() !== null) peer.authPrompts++;
  let secret: Uint8Array;
  try {
    ({ secret } = peer.vault.key(tokenFile));
  } catch (e) {
    if (e instanceof TokenRefused) throw tokenRefused(e.operation);
    throw e;
  }
  try {
    const d0 = performance.now();
    const all = await held(peer);
    const admin = currentAdmin(all.records(), authority, Date.now());
    const unsigned = signBallot(
      all.records(),
      task.ballot,
      authority,
      Number((admin?.body as Json | undefined)?.effectiveAt ?? 0),
      me,
      Date.now(),
    );
    const signed = new Signer(me, 'person', secret).sign(unsigned);
    peer.authPrompts++;
    const digestMs = Math.round(performance.now() - d0);
    const c0 = performance.now();
    if (validate(signed, all, { concepts: peer.concepts, directory: directoryOf(all) }) !== 'valid')
      throw verbRefusal('signature-invalid');
    await peer.storage.append(signed);
    const completeMs = Math.round(performance.now() - c0);
    void log;
    return { confirmed: await view(), signatures: 1, digestMs, completeMs };
  } finally {
    secret.fill(0);
  }
}

/** Upstream's `task-sign`: the ballot's task (`--election --ballot`) or any by `--task <key>`. */
async function taskSign(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const ms = (): number => Math.round(performance.now() - began);
  const a = pick(args, [
    'network',
    'election',
    'ballot',
    'task',
    'waitMs',
    'reject',
    ...TOKEN_ARGS,
  ]);
  party(peer);
  if (a.network === undefined) throw verbRefusal('network-required');
  const hasToken = TOKEN_ARGS.some((k) => Object.hasOwn(a, k));
  const byKey = a.task !== undefined;
  if (byKey) {
    if (a.election !== undefined || a.ballot !== undefined) throw verbRefusal('bad-arg');
    if (typeof a.task !== 'string' || !TASK_KEY.test(a.task)) throw verbRefusal('task-required');
  } else {
    if (a.election === undefined) throw verbRefusal('election-required');
    if (typeof a.ballot !== 'string' || !BALLOT_ID.test(a.ballot))
      throw verbRefusal('ballot-required');
  }
  const waitMs = waitOf(a);
  if (a.reject !== undefined && a.reject !== true) throw verbRefusal('bad-arg');
  const reject = a.reject === true;
  if (reject && hasToken) throw verbRefusal('bad-arg');
  const tokenFile = reject ? undefined : approvalFile(a);

  const { net, log, me } = await openOfficerNetwork(peer, { network: a.network });
  const authority = String((net.body as Json).authority);
  const election = byKey ? undefined : currentElection(log, authority, a.election, Date.now());
  const { task, waited } = await awaitTask(
    async () =>
      (await openTasks(peer, log, authority, me)).find((t) =>
        byKey
          ? t.key === a.task
          : t.election.id === election!.id && t.ballot.body.ballot === a.ballot,
      ),
    waitMs,
  );
  const done = await complete(peer, log, authority, me, task, tokenFile);
  if (byKey)
    return {
      task: task.key,
      signatureType: 'ballot',
      accepted: !reject,
      signatures: done.signatures,
      waitMs: waited,
      ...(reject ? {} : { digestMs: done.digestMs }),
      completeMs: done.completeMs,
      ms: ms(),
    };
  if (!reject && !done.confirmed) throw verbRefusal('ballot-not-confirmed');
  return {
    electionId: task.election.body.election,
    ballotId: task.ballot.body.ballot,
    accepted: !reject,
    confirmed: done.confirmed,
    signatures: done.signatures,
    waitMs: waited,
    digestMs: done.digestMs,
    completeMs: done.completeMs,
    ms: ms(),
  };
}

/** Upstream's `tasks`: every signature task waiting on this officer, with its key. */
async function tasks(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const a = pick(args, ['network', 'authority']);
  party(peer);
  if (a.authority !== undefined) throw verbRefusal('not-supported'); // open: device requests
  const { net, log, me } = await openOfficerNetwork(peer, { network: a.network });
  const authority = String((net.body as Json).authority);
  const open = await openTasks(peer, log, authority, me);
  return {
    tasks: open.map((t) => ({
      key: t.key,
      signatureType: 'ballot',
      threshold: t.threshold,
      signatures: t.signatures,
      openTasks: t.openTasks,
      reached: t.signatures >= t.threshold,
    })),
    deviceRequests: null,
    hidden: 0,
    ms: Math.round(performance.now() - began),
  };
}

export const TASK_VERBS: Registry = {
  'task-sign': taskSign,
  tasks,
};
