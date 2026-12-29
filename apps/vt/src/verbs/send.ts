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
 * rendezvous, the first voter signs the block and hands it to every member, and every member signs
 * its consent with its device key, one prompt per block, and sends the block with it. So the block
 * reaches an officer if any one member does. A ballot whose pool does not form before voting closes
 * is `not-sent`.
 *
 * Then the officer's peer is asked what it holds (ADR-0005, amendment of 2026-12-28). `sent` means
 * an officer said it holds the block and this consent; without that answer the ballot is `not-sent`
 * with `undelivered`, and the records still go out when the officer is reached. `counted` says
 * whether the block counts as things stand: whole, witnessed in time, no voter counted before. A
 * block some member never consented to, or one that holds a voter already counted, will not count, so
 * its other voters pool again, with the vote sealed afresh under a new nonce: the same sealed text
 * or nonce in two blocks would link it to the voter they share (law F2).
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
import { widestVote } from '../election/ballots';
import { electionIn } from '../election/election';
import { electionKey, sealVote } from '../election/keys';
import {
  POOL_INFO,
  POOL_QUIET_MS_DEFAULT,
  POOL_QUIET_MS_MAX,
  POOL_QUIET_MS_MIN,
  blockRecord,
  consentRecord,
  formationHolds,
  formationOf,
  type BlockVoterBody,
  type Entry,
  type Formation,
  type Formed,
  type Presence,
} from '../election/pool';
import {
  loadVote,
  peerDirOf,
  revealVote,
  voteNonce,
  type VoteEntry,
  type VoteRecord,
} from '../election/saved-vote';
import { userIdOf } from '../governance/found';
import type { VoteState } from '../daemon/counting';
import { PoolUnreachable, type PoolRequest } from '../pool-wire';
import { canonicalJson } from '../records';
import { Directory, signatureRefusal } from '../signing';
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

/** How long a block has, from its forming, to be held, whole and witnessed before the voter moves on. */
export const SETTLE_MS = 30_000;
/** The least time a vote sent earlier gets to reach the officer when `send` runs again. */
const REACH_MS = 5_000;

type Status =
  | { readonly phase: 'sent'; readonly counted: boolean }
  | {
      readonly phase: 'not-sent';
      readonly reason: 'voting-closed' | 'failed' | 'already-voted' | 'undelivered';
    };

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

/** This device's consents for a registrant on a ballot, newest first: each names a block it is in. */
function consentsOf(b: Ballot, all: PenLog): Rec<BlockVoterBody>[] {
  return (all.ofConcept(key(VOTE_BLOCK_VOTER)) as Rec<BlockVoterBody>[])
    .filter(
      (r) =>
        r.author === b.author &&
        r.body.election === b.electionId &&
        r.body.ballot === b.ballotId &&
        r.body.voter === b.voter,
    )
    .sort((x, y) => y.stamp - x.stamp || (x.id < y.id ? -1 : 1));
}

type Envelope =
  | { readonly kind: 'entry'; readonly pool: string; readonly entry: Entry }
  | {
      readonly kind: 'form';
      readonly pool: string;
      readonly form: Formation;
    }
  /** The block, signed by its first voter, with the key that signed it. */
  | { readonly kind: 'block'; readonly pool: string; readonly block: Rec; readonly key: string };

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

interface Ballot {
  readonly peer: Peer;
  readonly args: Answer;
  readonly rendezvous: string;
  readonly electionId: string;
  readonly ballotId: string;
  readonly voter: string;
  /** The user this device signs as. */
  readonly author: string;
  /** The vote sealed for one pool: a fresh nonce and a fresh seal each time. */
  readonly seal: () => string;
  readonly closesAt: number;
  readonly quietMs: number;
  /** Token reads this call made: the reveal, then one per consent. */
  readonly reads: { n: number };
}

type Ask = (q: PoolRequest) => Promise<Readonly<Record<string, unknown>>>;

/** One ballot's pools, from presenting until the vote is settled or voting closes. */
async function poolBallot(b: Ballot): Promise<Status> {
  const wire = b.peer.pool;
  if (!wire) return { phase: 'not-sent', reason: 'failed' };
  const ask: Ask = (q) => wire.ask(b.rendezvous, q, ASK_MS);
  const topic = `${b.electionId}/${b.ballotId}`;
  while (Date.now() < b.closesAt) {
    // A vote sent before, by this call or an earlier one: nothing more to do unless its block is lost.
    const before = await settled(b, ask);
    if (before) return before;
    if ((await countedOf(b, ask, [b.voter])).length > 0)
      // Counted through a block this device did not consent to: another device of the same voter.
      return { phase: 'not-sent', reason: 'already-voted' };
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
    const failed = await member(b, ask, me, formed);
    await ask({ op: 'leave', poolKey: me.publicKey }).catch(() => undefined);
    if (failed) return failed;
  }
  // Voting closed. A vote an officer holds is sent, whether or not it was witnessed in time.
  const last = await settled(b, ask);
  return last ?? { phase: 'not-sent', reason: 'voting-closed' };
}

/** Those of `voters` the officer says are in a block that counts on this ballot; none when it is silent. */
async function countedOf(b: Ballot, ask: Ask, voters: readonly string[]): Promise<string[]> {
  const r = await ask({
    op: 'counted',
    election: b.electionId,
    ballot: b.ballotId,
    voters,
  }).catch(() => null);
  return Array.isArray(r?.counted)
    ? r.counted.filter((v): v is string => typeof v === 'string')
    : [];
}

/**
 * What became of the votes this device has consented to: the answer once one counts, or once waiting
 * will not change it; `null` when there is none, or none can count any more, and the voter should
 * pool again.
 */
async function settled(b: Ballot, ask: Ask): Promise<Status | null> {
  const mine = consentsOf(b, await held(b.peer));
  if (mine.length === 0) return null;
  const began = Date.now();
  // The newest is the one still being settled; an older one was given up, and may count after all.
  const until = Math.max((mine[0] as Rec).stamp + SETTLE_MS, began + REACH_MS);
  let newest: VoteState = 'unknown';
  let holds = false;
  const offered = new Set<string>();
  for (;;) {
    await b.peer.replicate?.();
    for (const [i, c] of mine.entries()) {
      const r = await ask({
        op: 'vote',
        election: b.electionId,
        block: c.body.block,
        voter: b.voter,
      }).catch(() => null);
      const state = (typeof r?.state === 'string' ? r.state : 'unknown') as VoteState;
      if (state === 'counts') return { phase: 'sent', counted: true };
      if (state !== 'unknown') holds = true;
      else if (r?.state === 'unknown' && !offered.has(c.id)) {
        // It answered, so it is there, and it lacks this vote whatever the courier said.
        offered.add(c.id);
        b.peer.reoffer?.(b.rendezvous, [c.body.block, c.id]);
      }
      if (i === 0) newest = state;
    }
    const now = Date.now();
    const open = now < b.closesAt;
    if (newest === 'void' && open) return null;
    if (newest === 'late') return { phase: 'sent', counted: false };
    // Another member's consent is missing: it has until the block is `SETTLE_MS` old.
    if (newest === 'incomplete' && open && now >= (mine[0] as Rec).stamp + SETTLE_MS) return null;
    if (!open || now >= until)
      return holds
        ? { phase: 'sent', counted: false }
        : { phase: 'not-sent', reason: 'undelivered' };
    await sleep(TICK_MS);
  }
}

/** Takes this pool key's envelopes into `got` until `want` finds what it needs or the wait runs out. */
async function gather<T>(
  ask: Ask,
  me: { secret: string; publicKey: string },
  got: Envelope[],
  until: number,
  want: (got: readonly Envelope[]) => T | null,
): Promise<T | null> {
  for (;;) {
    const done = want(got);
    if (done !== null) return done;
    if (Date.now() >= until) return null;
    const r = await ask({ op: 'take', poolKey: me.publicKey });
    const boxes = (r.envelopes as unknown[] | undefined) ?? [];
    for (const box of boxes) {
      const e = opened(me.secret, box);
      if (e) got.push(e);
    }
    if (boxes.length === 0) await sleep(TICK_MS);
  }
}

/** A member's part in a formed pool: a status only when this device cannot go on, else `null`. */
async function member(
  b: Ballot,
  ask: Ask,
  me: { secret: string; publicKey: string },
  pool: Formed,
): Promise<Status | null> {
  const mine: Entry = { vote: b.seal(), voter: b.voter, author: b.author };
  const got: Envelope[] = [];
  const form = await agree(mine, ask, me, pool, b.closesAt, got, (vs) => countedOf(b, ask, vs));
  if (!form) return null;
  return consent(b, ask, me, pool, got, Math.min(b.closesAt, Date.now() + FORM_WAIT_MS), form);
}

/**
 * The members' exchange, up to the formation this member may consent to; `null` when the pool broke
 * up. Only the former sees who handed in which sealed vote. Every other member receives the block's
 * own lists, each sorted apart (law F2): once the election key is released a sealed vote opens, so a
 * member holding the pairs could read the others' votes by name.
 */
export async function agree(
  mine: Entry,
  ask: Ask,
  me: { secret: string; publicKey: string },
  pool: Formed,
  closesAt: number,
  /** Every envelope this pool key was handed: the signed block may come with the formation. */
  got: Envelope[] = [],
  /** Those of these voters that are in a block that counts already. */
  countedOf: (voters: readonly string[]) => Promise<readonly string[]> = async () => [],
): Promise<Formation | null> {
  const former = pool.members[0] as string;
  const wait = (): number => Math.min(closesAt, Date.now() + FORM_WAIT_MS);
  if (me.publicKey === former) {
    // The former gathers every member's entry, then hands each the formation.
    const others = pool.members.length - 1;
    const entries = await gather(ask, me, got, wait(), (all) => {
      const handed = all.filter(
        (e): e is Extract<Envelope, { kind: 'entry' }> => e.kind === 'entry' && e.pool === pool.id,
      );
      return handed.length >= others ? handed.map((e) => e.entry) : null;
    });
    if (!entries) return null;
    // One voter already counted would void the whole block, so that voter is left out of it.
    const counted = new Set(await countedOf(entries.map((e) => e.voter)));
    const formed = formationOf([...entries.filter((e) => !counted.has(e.voter)), mine], pool.at);
    if (!formationHolds(formed, mine)) return null;
    for (const m of pool.members)
      await ask({
        op: 'put',
        to: m,
        envelope: seal(m, { kind: 'form', pool: pool.id, form: formed }),
      });
  } else {
    await ask({
      op: 'put',
      to: former,
      envelope: seal(former, { kind: 'entry', pool: pool.id, entry: mine }),
    });
  }
  const sent = await gather(ask, me, got, wait(), (all) => {
    const f = all.find(
      (e): e is Extract<Envelope, { kind: 'form' }> => e.kind === 'form' && e.pool === pool.id,
    );
    return f ?? null;
  });
  // The rendezvous formed the pool, so its time is the block's, whatever the former says.
  if (!sent || !formationHolds(sent.form, mine) || sent.form.stamp !== pool.at) return null;
  // The former should have left a counted voter out; a member that signs beside one wastes its vote.
  return (await countedOf(sent.form.voters)).length > 0 ? null : sent.form;
}

/** A signed block that is the one this member computed, signed by the key its author is named for. */
function blockOk(e: Extract<Envelope, { kind: 'block' }>, computed: Rec): boolean {
  try {
    if (e.block.id !== computed.id || e.block.author !== userIdOf(e.key)) return false;
    const dir = new Directory();
    dir.add(e.block.author, e.key, 'person');
    return signatureRefusal(dir, e.block) === null;
  } catch {
    return false;
  }
}

/**
 * The block, signed by its first voter and handed to every member, then this member's consent. Each
 * member keeps and sends both, so one member reaching an officer is enough for the block.
 */
async function consent(
  b: Ballot,
  ask: Ask,
  me: { secret: string; publicKey: string },
  pool: Formed,
  got: Envelope[],
  until: number,
  form: Formation,
): Promise<Status | null> {
  const { stamp } = form;
  const block = blockRecord(b.electionId, b.ballotId, form);
  const writes = form.voters[0] === b.voter;
  let signedBlock: Rec | null = null;
  if (!writes) {
    // No signed block, no consent: a block its first voter never signed can never count.
    const e = await gather(ask, me, got, until, (all) => {
      const f = all.find(
        (x): x is Extract<Envelope, { kind: 'block' }> =>
          x.kind === 'block' && x.pool === pool.id && blockOk(x, block),
      );
      return f ?? null;
    });
    if (!e) return null;
    signedBlock = e.block;
  }
  b.reads.n++;
  const ok = approve(b.peer, b.args);
  try {
    if (ok.me !== b.author) return { phase: 'not-sent', reason: 'failed' };
    const all = await held(b.peer);
    signedBlock ??= signed(b.peer, all, ok, block);
    const c = signed(
      b.peer,
      all.appendAll([signedBlock]),
      ok,
      consentRecord(block as Rec<BlockBody>, b.voter, ok.me, stamp),
    );
    if (writes)
      for (const m of pool.members)
        if (m !== me.publicKey)
          await ask({
            op: 'put',
            to: m,
            envelope: seal(m, { kind: 'block', pool: pool.id, block: signedBlock, key: ok.pub }),
          });
    await b.peer.storage.append(signedBlock);
    await b.peer.storage.append(c);
  } catch (e) {
    // The rendezvous went silent before this member consented to anything: pool again.
    if (e instanceof PoolUnreachable) return null;
    return { phase: 'not-sent', reason: 'failed' };
  } finally {
    ok.secret.fill(0);
  }
  return null;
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
      const pad = widestVote(all, electionId, v.ballotId);
      let status: Status;
      try {
        status = await poolBallot({
          peer,
          args: a,
          rendezvous: to as string,
          electionId,
          ballotId: v.ballotId,
          voter: record.voter.registrantId,
          author: userIdOf(record.voter.deviceKey),
          seal: () =>
            sealVote(
              k.groupKey,
              electionId,
              v.ballotId,
              canonicalJson({ ...v, nonce: voteNonce() }),
              pad,
            ),
          closesAt: e.castingCloses,
          quietMs,
          reads,
        });
      } catch {
        status = { phase: 'not-sent', reason: 'failed' };
      }
      return { ballotId: v.ballotId, status };
    }),
  );
  const shown = ballots.map(({ ballotId, status }) => ({
    ballotId,
    phase: status.phase,
    ...(status.phase === 'not-sent' ? { reason: status.reason } : { counted: status.counted }),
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
