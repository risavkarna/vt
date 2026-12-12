/**
 * The voter's `send` (plan 2.2, track 5), with upstream's arguments, refusals and answer
 * (`vote-cli` `verbs/voter/send.ts` `runSend`, over `workflows` `voter/run-vote-send.ts` and
 * `voter/vote-sending.ts` `sendSavedVote`, read at a8b3835).
 *
 * The steps run in upstream's order. The saved vote's marker is read with no token, so a call with
 * no saved vote costs no prompt. The officer's peer the voter joined through is the rendezvous: a
 * poll proves it answers before the vote is opened (upstream's reachability probe). Then the vote
 * is opened with the token, the election's key and voting window are read, and each ballot pools
 * (`election/pool.ts`): its vote is sealed to the election key, a throwaway pool key presents it,
 * and once a pool of three or more forms, the members trade sealed envelopes through the
 * rendezvous, the first voter writes the block and every member signs its consent with its device
 * key, one prompt per block. A ballot whose pool does not form before voting closes is `not-sent`.
 *
 * Laws: F2 (the block keeps votes and voters apart; the rendezvous reads no envelope), B5 (pool
 * keys, presences and mailboxes are memory only), H6 (each consent is signed by the device the
 * registrant's association names), C6 (block and consents reach the officer by replication), H7
 * (the answer carries no key, vote or envelope).
 *
 * @module
 */

import { performance } from 'node:perf_hooks';

import { openWith, sealTo, transportKeyPair } from '@cosys/crypto';
import { PenLog, type Rec } from '@cosys/meta';

import { VOTE_BLOCK_VOTER, key } from '../concepts';
import type { Answer } from '../ctl/protocol';
import type { Peer, Registry } from '../daemon/peer';
import type { BlockBody } from '../election/count';
import { POOL_MIN } from '../election/count';
import { electionIn } from '../election/election';
import { electionKey, sealVote } from '../election/keys';
import {
  POOL_INFO,
  POOL_QUIET_MS_DEFAULT,
  POOL_QUIET_MS_MAX,
  POOL_QUIET_MS_MIN,
  blockRecord,
  consentRecord,
  type BlockVoterBody,
  type Formed,
  type Presence,
} from '../election/pool';
import {
  loadVote,
  peerDirOf,
  revealVote,
  type VoteEntry,
  type VoteRecord,
} from '../election/saved-vote';
import { userIdOf } from '../governance/found';
import { PoolUnreachable } from '../pool-wire';
import { canonicalJson } from '../records';
import { voterRefusal } from './join';
import { held } from './officer';
import { tokenForm } from './registration-policy';
import { approve, signed } from './voter-ceremony';
import { networkArg, openVoterNetwork, party, pick } from './voter-reads';

const ELECTION_ID = /^[A-Za-z0-9._-]{1,128}$/;
const APPROVAL = ['tokenFile', 'approvalToken'];
/** Upstream's `PROBE_BUDGET_MS` and the bounds `send` accepts. */
export const PROBE_BUDGET_MS = 20_000;
const PROBE_MIN = 1000;
const PROBE_MAX = 60_000;
/** How long one rendezvous call may take before the rendezvous counts as gone. */
const ASK_MS = 10_000;
/** How long a member waits for the former's envelope, and a former for its members'. */
const FORM_WAIT_MS = 30_000;
const TICK_MS = 500;

type Status =
  | { readonly phase: 'sent' }
  | { readonly phase: 'not-sent'; readonly reason: 'voting-closed' | 'failed' | 'already-voted' };

const ms = (began: number): number => Math.round(performance.now() - began);
const sleep = (n: number): Promise<void> => new Promise((r) => setTimeout(r, n));

function electionArg(a: Answer): string {
  const v = a['election'];
  if (typeof v !== 'string' || v.length === 0) throw voterRefusal('election-required');
  if (!ELECTION_ID.test(v)) throw voterRefusal('bad-arg');
  return v;
}

/** A bounded number argument: `^\d{lo,hi}$` and within [min, max], else `code`. */
function bounded(
  v: unknown,
  digits: RegExp,
  min: number,
  max: number,
  code: string,
): number | undefined {
  if (v === undefined) return undefined;
  if (typeof v !== 'string' || !digits.test(v)) throw voterRefusal(code);
  const n = Number(v);
  if (n < min || n > max) throw voterRefusal(code);
  return n;
}

/** Whether a consent of this registrant on this ballot is already held: the vote went in a block. */
function recorded(all: PenLog, electionId: string, ballot: string, registrant: string): boolean {
  return all
    .records()
    .some(
      (r) =>
        r.concept === key(VOTE_BLOCK_VOTER) &&
        (r.body as BlockVoterBody).election === electionId &&
        (r.body as BlockVoterBody).ballot === ballot &&
        (r.body as BlockVoterBody).voter === registrant,
    );
}

/** What a member hands the former: its sealed vote, its registrant and the user its device signs as. */
interface Entry {
  readonly vote: string;
  readonly voter: string;
  readonly author: string;
}

type Envelope =
  | { readonly kind: 'entry'; readonly pool: string; readonly entry: Entry }
  | {
      readonly kind: 'form';
      readonly pool: string;
      readonly entries: readonly Entry[];
      readonly stamp: number;
    };

const seal = (to: string, e: Envelope): unknown =>
  sealTo(to, new TextEncoder().encode(JSON.stringify(e)), POOL_INFO);

function opened(secret: string, box: unknown): Envelope | null {
  const pt = openWith(secret, box as Parameters<typeof openWith>[1], POOL_INFO);
  if (!pt) return null;
  try {
    return JSON.parse(new TextDecoder().decode(pt)) as Envelope;
  } catch {
    return null;
  }
}

/** A well-formed formation: at least `POOL_MIN` entries, no voter twice, this member's own in it. */
function formOk(entries: readonly Entry[], mine: Entry): boolean {
  const voters = entries.map((e) => e.voter);
  return (
    entries.length >= POOL_MIN &&
    new Set(voters).size === voters.length &&
    entries.some((e) => e.vote === mine.vote && e.voter === mine.voter && e.author === mine.author)
  );
}

interface Ballot {
  readonly peer: Peer;
  readonly args: Answer;
  readonly rendezvous: string;
  readonly electionId: string;
  readonly ballotId: string;
  readonly entry: Entry;
  readonly closesAt: number;
  readonly quietMs: number;
  /** Token reads this call made: the reveal, then one per consent. */
  readonly reads: { n: number };
}

/** One ballot's pool, from presenting to the signed consent, or `not-sent` when voting closes. */
async function poolBallot(b: Ballot): Promise<Status> {
  const wire = b.peer.pool;
  if (!wire) return { phase: 'not-sent', reason: 'failed' };
  const ask = (q: Parameters<typeof wire.ask>[1]): Promise<Readonly<Record<string, unknown>>> =>
    wire.ask(b.rendezvous, q, ASK_MS);
  const topic = `${b.electionId}/${b.ballotId}`;
  while (Date.now() < b.closesAt) {
    // A throwaway key per attempt: no two pools see the same key, and none sees the voter's own.
    const me = transportKeyPair();
    let formed: Formed | null = null;
    while (Date.now() < b.closesAt) {
      const p = (await ask({ op: 'present', topic, poolKey: me.publicKey, quietMs: b.quietMs }))
        .presence as Presence | undefined;
      if (p?.state === 'formed') {
        formed = p.pool;
        break;
      }
      await sleep(TICK_MS);
    }
    if (!formed) break;
    const status = await member(b, ask, me, formed);
    await ask({ op: 'leave', poolKey: me.publicKey }).catch(() => undefined);
    if (status) return status;
  }
  return { phase: 'not-sent', reason: 'voting-closed' };
}

/** Takes this pool key's envelopes until `want` finds what it needs or the wait runs out. */
async function gather<T>(
  ask: (q: never) => Promise<Readonly<Record<string, unknown>>>,
  me: { secret: string; publicKey: string },
  until: number,
  want: (got: Envelope[]) => T | null,
): Promise<T | null> {
  const got: Envelope[] = [];
  while (Date.now() < until) {
    const r = await (ask as (q: unknown) => Promise<Readonly<Record<string, unknown>>>)({
      op: 'take',
      poolKey: me.publicKey,
    });
    for (const box of (r.envelopes as unknown[] | undefined) ?? []) {
      const e = opened(me.secret, box);
      if (e) got.push(e);
    }
    const done = want(got);
    if (done !== null) return done;
    await sleep(TICK_MS);
  }
  return null;
}

/** A member's part in a formed pool; `null` when the pool broke up and pooling goes on. */
async function member(
  b: Ballot,
  ask: (q: never) => Promise<Readonly<Record<string, unknown>>>,
  me: { secret: string; publicKey: string },
  pool: Formed,
): Promise<Status | null> {
  const put = ask as (q: unknown) => Promise<unknown>;
  const former = pool.members[0] as string;
  const until = Math.min(b.closesAt, Date.now() + FORM_WAIT_MS);
  if (me.publicKey === former) {
    // The former gathers every member's entry, then hands each the formation.
    const others = pool.members.length - 1;
    const entries = await gather(ask, me, until, (got) => {
      const mine = got.filter(
        (e): e is Extract<Envelope, { kind: 'entry' }> => e.kind === 'entry' && e.pool === pool.id,
      );
      return mine.length >= others ? mine.map((e) => e.entry) : null;
    });
    if (!entries) return null;
    const all = [...entries, b.entry];
    if (!formOk(all, b.entry)) return null;
    for (const m of pool.members)
      await put({
        op: 'put',
        to: m,
        envelope: seal(m, { kind: 'form', pool: pool.id, entries: all, stamp: pool.at }),
      });
  } else {
    await put({
      op: 'put',
      to: former,
      envelope: seal(former, { kind: 'entry', pool: pool.id, entry: b.entry }),
    });
  }
  const form = await gather(ask, me, Math.min(b.closesAt, Date.now() + FORM_WAIT_MS), (got) => {
    const f = got.find(
      (e): e is Extract<Envelope, { kind: 'form' }> => e.kind === 'form' && e.pool === pool.id,
    );
    return f ?? null;
  });
  if (!form || !formOk(form.entries, b.entry)) return null;
  return consent(b, form.entries, form.stamp);
}

/** Writes the block (as its first voter) and this member's consent, signed with the device key. */
async function consent(b: Ballot, entries: readonly Entry[], stamp: number): Promise<Status> {
  const first = [...entries].sort((x, y) => (x.voter < y.voter ? -1 : 1))[0] as Entry;
  const block = blockRecord(b.electionId, b.ballotId, entries, first.author, stamp);
  const writes = first.voter === b.entry.voter;
  // A voter's peer holds no other voter's association, so it cannot check the first voter's
  // signature on the block; it checks its consent against the block it computed, which has the
  // same id. The officer's peer holds both and checks both as they arrive.
  b.reads.n++;
  const ok = approve(b.peer, b.args);
  try {
    if (ok.me !== b.entry.author) return { phase: 'not-sent', reason: 'failed' };
    const all = await held(b.peer);
    const signedBlock = writes ? signed(b.peer, all, ok, block) : null;
    const c = signed(
      b.peer,
      PenLog.of([...all.records(), signedBlock ?? block]),
      ok,
      consentRecord(block as Rec<BlockBody>, b.entry.voter, ok.me, stamp),
    );
    if (signedBlock) await b.peer.storage.append(signedBlock);
    await b.peer.storage.append(c);
  } catch {
    return { phase: 'not-sent', reason: 'failed' };
  } finally {
    ok.secret.fill(0);
  }
  await b.peer.replicate?.();
  return { phase: 'sent' };
}

async function send(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const a = pick(args, ['network', 'election', 'probeBudgetMs', 'poolQuietMs', ...APPROVAL]);
  party(peer);
  const network = networkArg(a);
  const electionId = electionArg(a);
  const probeMs =
    bounded(a.probeBudgetMs, /^\d{4,5}$/, PROBE_MIN, PROBE_MAX, 'probe-budget-invalid') ??
    PROBE_BUDGET_MS;
  const quietMs =
    bounded(
      a.poolQuietMs,
      /^\d{3,5}$/,
      POOL_QUIET_MS_MIN,
      POOL_QUIET_MS_MAX,
      'pool-quiet-invalid',
    ) ?? POOL_QUIET_MS_DEFAULT;
  const token = tokenForm(a);
  const o = await openVoterNetwork(peer, network);
  // The marker, with no token.
  const saved = loadVote(peerDirOf(peer), electionId, null);
  if (saved.kind === 'none') throw voterRefusal('no-saved-vote');
  if (saved.kind === 'unreadable') throw voterRefusal('saved-vote-unreadable');
  const promptsBefore = peer.authPrompts;
  const reads = { n: 0 };
  const tSend = performance.now();
  const refused = (kind: string): never => {
    throw voterRefusal(`send:${kind}`);
  };
  const rendezvous = peer.cadre.joinedThrough(network);
  if (!peer.pool) refused('no-network');
  if (rendezvous.length === 0) refused('no-rendezvous');
  // The reachability probe: the first rendezvous that answers within the budget.
  let to: string | null = null;
  const probeUntil = Date.now() + probeMs;
  for (const p of rendezvous) {
    const left = probeUntil - Date.now();
    if (left <= 0) break;
    try {
      await peer.pool!.ask(p, { op: 'poll' }, left);
      to = p;
      break;
    } catch (e) {
      if (!(e instanceof PoolUnreachable)) throw e;
    }
  }
  if (to === null) return refused('rendezvous-unreachable');
  let record: VoteRecord;
  try {
    reads.n++;
    record = revealVote(peer.vault, token, electionId, saved.box);
  } catch {
    return refused('unreadable');
  }
  const all = await held(peer);
  const e = electionIn(o.log, electionId);
  const k = e ? electionKey(all, e, electionId) : null;
  if (!e || !k) return refused('election-key-missing');
  if (Date.now() >= e.castingCloses) return refused('voting-closed');
  const ballots = await Promise.all(
    record.votes.map(async (v: VoteEntry) => {
      const registrant = record.voter.registrantId;
      if (recorded(await held(peer), electionId, v.ballotId, registrant))
        return { ballotId: v.ballotId, status: { phase: 'sent' } as Status };
      const entry: Entry = {
        vote: sealVote(k.groupKey, electionId, v.ballotId, canonicalJson(v)),
        voter: registrant,
        author: userIdOf(record.voter.deviceKey),
      };
      let status: Status;
      try {
        status = await poolBallot({
          peer,
          args: a,
          rendezvous: to as string,
          electionId,
          ballotId: v.ballotId,
          entry,
          closesAt: e.castingCloses,
          quietMs,
          reads,
        });
      } catch (e) {
        status = { phase: 'not-sent', reason: 'failed' };
      }
      return { ballotId: v.ballotId, status };
    }),
  );
  const shown = ballots.map(({ ballotId, status }) => ({
    ballotId,
    phase: status.phase,
    ...(status.phase === 'not-sent' ? { reason: status.reason } : {}),
  }));
  return {
    electionId,
    ballots: shown,
    committed: shown.filter((x) => x.phase === 'sent').length,
    tokenReads: reads.n,
    sendUnwraps: peer.authPrompts - promptsBefore,
    sendMs: ms(tSend),
    ms: ms(began),
  };
}

export const SEND_VERBS: Registry = { send };
