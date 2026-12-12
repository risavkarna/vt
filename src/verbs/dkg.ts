/**
 * Keyholder `dkg` and `dkg-status` through the daemons (plan 4.1; laws F7, C6).
 *
 * `dkg` drives this keyholder's half of the key ceremony as upstream's verb does: each drive posts
 * every round that is due now (upstream's `advanceDkg`, at most 8 actions), and the verb drives
 * again after a pause until the key is published, or gives up at its bound (`dkg-timeout`). The
 * rounds are vt's records (`src/election/keys.ts`): round 0 a digest, round 1 the commitment it
 * binds, round 2 the sealed shares, round 3 an acknowledgement or a complaint, round 4 the key the
 * keyholder derived, and the published key once every statement agrees. Each drive's records go to
 * the network's other peers when the call ends (C6), so the other keyholders see them.
 *
 * The token opens the keyholder's key only for a round that is due. Upstream's vault counts its
 * openings per round (round 0 once, rounds 1 to 3 twice, round 4 three times, publishing once), and
 * a refusal reports what the call cost (`unwraps=N`); a drive with nothing due costs nothing, so a
 * keyholder waiting for others needs no token.
 *
 * A keyholder's round secrets live in its daemon's memory for the ceremony, where upstream keeps them
 * in its vault, so a daemon that restarts mid-ceremony cannot finish it yet (plan 4.1, open).
 *
 * `dkg-status` reads the phase in upstream's words: `blocked` until every seat is taken,
 * `not-started`, `in-progress`, `restarting` after a complaint ended an attempt, `complete` and
 * `failed`.
 *
 * @module
 */

import { bytesToHex, sha256Hex, signingPublicKey } from '@cosys/crypto';
import type { PenLog, Rec } from '@cosys/meta';

import {
  DKG_ACK,
  DKG_COMMIT,
  DKG_COMMITMENT,
  DKG_COMPLAINT,
  DKG_SHARE,
  ELECTION_KEY,
  ELECTION_PROPOSAL,
  INVITATION,
  INVITATION_ANSWER,
  key,
} from '../concepts';
import type { Answer } from '../ctl/protocol';
import type { Peer, Registry } from '../daemon/peer';
import { keepShare } from '../daemon/shares';
import { seatedElection, type ElectionBody } from '../election/election';
import { KEYHOLDER_INVITE } from '../election/keyholders';
import { Keyholder, keyPhase, type KeyPhase } from '../election/keys';
import type { ElectionProposalBody } from '../election/setup';
import { userIdOf } from '../governance/found';
import { Signer } from '../signing';
import { validate } from '../validation';
import { TokenRefused } from '../vault';
import { keyholderArgs, keyholderRefusal, type Spec } from './authority-join';
import { openKeyholderNetwork } from './keyholder-seat';
import { directoryOf, held } from './officer';
import { Refusal } from './refusals';

type Body = Readonly<Record<string, unknown>>;
const bodyOf = (r: Rec): Body => r.body as Body;

/** Upstream's bounds and pauses (`dkg.ts`). */
export const DKG_BOUND_DEFAULT_MS = 900_000;
export const DKG_MAX_DRIVES_DEFAULT = 400;
const PAUSE_AFTER_PROGRESS_MS = 1_500;
const PAUSE_IDLE_MS = 4_000;
/** Most actions one drive takes (upstream's `advanceDkg` loop). */
const ACTIONS_PER_DRIVE = 8;

/** The key openings upstream's vault makes to post each round. */
const OPENINGS: Readonly<Record<string, number>> = { 0: 1, 1: 2, 2: 2, 3: 2, 4: 3, publish: 1 };

const DKG_SPEC: Readonly<Record<string, Spec>> = {
  network: { kind: 'network', required: true },
  election: { kind: 'election', required: true },
  tokenFile: { kind: 'abs-path' },
  boundMs: { kind: 'int', min: 1_000, max: 3_600_000 },
  maxDrives: { kind: 'int', min: 1, max: 2_000 },
};

const STATUS_SPEC: Readonly<Record<string, Spec>> = {
  network: { kind: 'network', required: true },
  election: { kind: 'election', required: true },
};

/** Each daemon's keyholders, by election: their round secrets, for this boot. */
export const KEYHOLDERS = new WeakMap<Peer, Map<string, Keyholder>>();

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** The proposal's seats, by name, in the order it names them. */
export function proposalOf(log: PenLog, election: string): ElectionProposalBody | null {
  const p = log
    .records()
    .filter((r) => r.concept === key(ELECTION_PROPOSAL))
    .filter((r) => bodyOf(r).election === election)
    .sort((a, b) => b.stamp - a.stamp)[0];
  return p ? (p.body as ElectionProposalBody) : null;
}

/** The users who accepted a seat of this election, by seat name. */
export function seatHolders(log: PenLog, election: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const seat of log.records())
    if (
      seat.concept === key(INVITATION) &&
      bodyOf(seat).type === KEYHOLDER_INVITE &&
      bodyOf(seat).election === election
    )
      for (const a of log.records())
        if (
          a.concept === key(INVITATION_ANSWER) &&
          bodyOf(a).accepted === true &&
          a.refs.some((x) => x.role === 'answers' && x.target === seat.id)
        )
          out.set(String(bodyOf(seat).name), String(bodyOf(a).user));
  return out;
}

/** Upstream's DKG phase: what the evaluator says of the election's current state. */
function phaseOf(
  log: PenLog,
  election: string,
): { word: string; e: ElectionBody | null; p: KeyPhase | null } {
  const proposal = proposalOf(log, election);
  const e = seatedElection(log, election);
  if (!proposal || !e) return { word: 'blocked', e: null, p: null };
  if (proposal.threshold < 2 || e.keyholders.length < proposal.keyholders.length)
    return { word: 'blocked', e, p: null };
  const p = keyPhase(log, e, election, Date.now());
  const ours = log
    .records()
    .filter(
      (r) =>
        [DKG_COMMIT, DKG_COMMITMENT, DKG_SHARE, DKG_ACK, DKG_COMPLAINT, ELECTION_KEY]
          .map((c) => key(c))
          .includes(r.concept) && bodyOf(r).election === election,
    );
  if (p.phase === 'ready') return { word: 'complete', e, p };
  if (p.phase === 'failed') return { word: 'failed', e, p };
  if (ours.length === 0) return { word: 'not-started', e, p };
  const started = ours.some((r) => bodyOf(r).attempt === p.attempt);
  return { word: p.attempt > 1 && !started ? 'restarting' : 'in-progress', e, p };
}

/** This keyholder's messages of the ceremony, as upstream counts its rows: one per round posted. */
function ownMessages(log: PenLog, election: string, me: string): number {
  const rounds = new Set<string>();
  const round: Readonly<Record<string, string>> = {
    [key(DKG_COMMIT)]: '0',
    [key(DKG_COMMITMENT)]: '1',
    [key(DKG_SHARE)]: '2',
    [key(DKG_ACK)]: '3',
    [key(DKG_COMPLAINT)]: '3',
    [key(ELECTION_KEY)]: '4',
  };
  for (const r of log.records()) {
    const n = round[r.concept];
    if (n !== undefined && r.author === me && bodyOf(r).election === election)
      rounds.add(`${String(bodyOf(r).attempt)}/${n}`);
  }
  return rounds.size;
}

async function dkgStatus(peer: Peer, args: Answer): Promise<Answer> {
  const began = Date.now();
  keyholderArgs('dkg-status', args, STATUS_SPEC);
  const election = args.election as string;
  const { log } = await openKeyholderNetwork(peer, 'dkg-status', args.network as string);
  const { word, p } = phaseOf(log, election);
  const names = new Map([...seatHolders(log, election)].map(([n, u]) => [u, n]));
  // Upstream lists the others it waits on, never itself, and nothing once the ceremony is over or blocked.
  const pub = peer.vault.publicKey();
  const me = pub === null ? null : userIdOf(pub);
  const late =
    p && 'late' in p && !['blocked', 'complete', 'failed'].includes(word)
      ? p.late.filter((u) => u !== me)
      : [];
  return {
    electionId: election,
    phase: word,
    // Upstream's verb reads fields its status does not carry, so these are always null.
    round: null,
    selfState: null,
    overdue: late.map((u) => names.get(u) ?? '(unnamed)').sort(),
    ms: Date.now() - began,
  };
}

async function dkg(peer: Peer, args: Answer): Promise<Answer> {
  const began = Date.now();
  keyholderArgs('dkg', args, DKG_SPEC);
  const before = peer.authPrompts;
  try {
    return await driving(peer, args, began, before);
  } catch (e) {
    // Upstream's `measureUnwraps`: a refusal says what the call cost in key openings.
    if (e instanceof Refusal && e.name === 'KeyholderVerbError')
      throw new Refusal(e.name, e.code, `${e.text} unwraps=${peer.authPrompts - before}`, e.causes);
    throw e;
  }
}

async function driving(peer: Peer, args: Answer, began: number, before: number): Promise<Answer> {
  const election = args.election as string;
  const boundMs = typeof args.boundMs === 'undefined' ? DKG_BOUND_DEFAULT_MS : Number(args.boundMs);
  const maxDrives =
    typeof args.maxDrives === 'undefined' ? DKG_MAX_DRIVES_DEFAULT : Number(args.maxDrives);
  const tokenFile = typeof args.tokenFile === 'string' ? args.tokenFile : undefined;
  const pub = peer.vault.publicKey();
  // An empty store refuses before the network is opened: no seat of any election is this device's.
  const me = pub === null ? null : userIdOf(pub);
  const seated = async (): Promise<boolean> =>
    me !== null &&
    (await held(peer))
      .records()
      .some(
        (r) =>
          r.concept === key(INVITATION_ANSWER) &&
          bodyOf(r).accepted === true &&
          bodyOf(r).user === me,
      );
  if (!(await seated())) throw keyholderRefusal('dkg', 'identity-not-found');
  await openKeyholderNetwork(peer, 'dkg', args.network as string);
  const first = await held(peer);
  if (![...seatHolders(first, election).values()].includes(me as string))
    throw keyholderRefusal('dkg', 'identity-not-found');
  const user = me as string;
  let drives = 0;
  let advancing = 0;
  let actions = 0;
  for (;;) {
    if (drives >= maxDrives || Date.now() - began >= boundMs)
      throw keyholderRefusal('dkg', 'dkg-timeout');
    drives++;
    const taken = await drive(peer, election, user, tokenFile);
    if (taken > 0) advancing++;
    actions += taken;
    // What this drive wrote reaches the other keyholders before the pause (C6).
    if (taken > 0) await peer.replicate?.();
    const log = await held(peer);
    const { word, e, p } = phaseOf(log, election);
    if (word === 'failed') throw keyholderRefusal('dkg', 'dkg-failed');
    if (word === 'complete' && e && p && p.phase === 'ready') {
      const holder = KEYHOLDERS.get(peer)?.get(election);
      return {
        phase: 'complete',
        attempt: p.attempt,
        drives,
        advancing,
        actions,
        hasShare: holder?.hasShare === true,
        threshold: e.keyholderNeed,
        participants: p.participants.length,
        jointKeyTag: sha256Hex(new TextEncoder().encode(p.key.groupKey)).slice(0, 16),
        ownMessages: ownMessages(log, election, user),
        dkgUnwraps: peer.authPrompts - before,
        ms: Date.now() - began,
      };
    }
    await sleep(taken > 0 ? PAUSE_AFTER_PROGRESS_MS : PAUSE_IDLE_MS);
  }
}

/** One drive: every round due now, each signed and checked before it is written. Returns how many. */
async function drive(
  peer: Peer,
  election: string,
  me: string,
  tokenFile: string | undefined,
): Promise<number> {
  let taken = 0;
  for (let i = 0; i < ACTIONS_PER_DRIVE; i++) {
    const log = await held(peer);
    const { word, e } = phaseOf(log, election);
    if (!e || word === 'blocked' || word === 'complete' || word === 'failed') break;
    let mine = KEYHOLDERS.get(peer);
    if (!mine) KEYHOLDERS.set(peer, (mine = new Map()));
    let holder = mine.get(election);
    if (!holder || holder.election.keyholders.join() !== e.keyholders.join()) {
      holder = new Keyholder(me, e, election);
      mine.set(election, holder);
    }
    const due = holder.due(log);
    if (due === null) break;
    // Upstream's vault refuses at the first use of the key the token opens.
    if (tokenFile === undefined) throw keyholderRefusal('dkg', 'auth-denied');
    peer.authPrompts += OPENINGS[String(due)] ?? 1;
    let secret: Uint8Array;
    try {
      ({ secret } = peer.vault.key(tokenFile));
    } catch (err) {
      if (err instanceof TokenRefused) throw keyholderRefusal('dkg', 'auth-denied');
      throw err;
    }
    try {
      const pub = bytesToHex(signingPublicKey(secret));
      if (userIdOf(pub) !== me) throw keyholderRefusal('dkg', 'auth-denied');
      const signer = new Signer(me, 'person', secret);
      const records = holder.step(log, Date.now()).map((r) => signer.sign(r));
      if (records.length === 0) break;
      let all = log;
      for (const r of records) {
        if (validate(r, all, { concepts: peer.concepts, directory: directoryOf(all) }) !== 'valid')
          throw keyholderRefusal('dkg', 'unknown');
        all = all.append(r);
      }
      for (const r of records) await peer.storage.append(r);
      // The share outlives this daemon: release may come after a restart.
      keepShare(peer, election, holder);
      taken++;
    } finally {
      secret.fill(0);
    }
  }
  return taken;
}

export const DKG_VERBS: Registry = { dkg, 'dkg-status': dkgStatus };
