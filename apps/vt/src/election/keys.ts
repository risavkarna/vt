/**
 * The election key (plan track 4; laws F6, F7, F8; upstream `doc/election.md` §keyholders).
 *
 * The election names its keyholders and k, how many released shares rebuild its key. Before
 * casting opens the keyholders run a dealerless DKG through records:
 *
 *   0. each publishes the digest of the commitment and transport key it will reveal (`DKG_COMMIT`),
 *      so no keyholder picks its commitment after seeing the others';
 *   1. once every digest is in, each reveals its commitment and a fresh transport key
 *      (`DKG_COMMITMENT`), which must hash to its digest;
 *   2. once it holds every other keyholder's commitment, each seals to every other keyholder the
 *      share it owes them (`DKG_SHARE`), readable by that recipient alone;
 *   3. once it holds a share from every other keyholder, each acknowledges that they all open and
 *      match (`DKG_ACK`), or complains;
 *   4. once every keyholder acknowledged, each derives the group key and states it (`ELECTION_KEY`);
 *   and the first to see every statement agree publishes the key (`DKG_RESULT`).
 *
 * These are upstream's five rounds (R0 commit .. R4 result) and its `ElectionKey` row.
 *
 * A keyholder whose share from a dealer does not open or does not match the dealer's commitment
 * complains instead (`DKG_COMPLAINT`), revealing its transport secret for that attempt so anyone can
 * judge. The attempt ends; whoever the complaint shows was wrong is left out, and the rest start
 * again, at most `DKG_MAX_ATTEMPTS` times, as upstream's evaluator does.
 *
 * The key exists only when every keyholder of an attempt has published the same group key and
 * verifying shares, and none another (F7). It is a fold over the log, so every party reads the same phase from the
 * same records. Votes are sealed to it. After the TSAs witness polls closed, each keyholder releases
 * its share (`KEY_RELEASE`, F6); a share released before that time is never used, and a share whose
 * point is not its keyholder's verifying share is left out. Any k good shares rebuild the secret,
 * which opens the votes (F8).
 *
 * A keyholder's DKG state and transport secret are its own (`Keyholder`), never in a record.
 *
 * @module
 */

import {
  combineShares,
  dealtShareValid,
  dkgIdentifier,
  dkgRound1,
  dkgRound2,
  dkgRound3,
  openWith,
  sealTo,
  transportKeyPair,
  transportPublicKey,
  type DkgCommitment,
  type DkgState,
  type KeyShare,
  type SealedBox,
} from '@cosys/crypto';
import type { PenLog, Rec } from '@cosys/meta';

import { sha256Hex } from '@cosys/crypto';

import {
  DKG_ACK,
  DKG_COMMIT,
  DKG_COMMITMENT,
  DKG_COMPLAINT,
  DKG_RESULT,
  DKG_SHARE,
  ELECTION_KEY,
  KEY_RELEASE,
  key,
} from '../concepts';
import { openSealed } from '../ecies';
import { canonicalJson, record } from '../records';
import type { ElectionBody } from './election';
import { witnessedAt } from './witness';

export const SHARE_INFO = 'cosys-vt/dkg-share/1';
export const BALLOT_INFO = 'cosys-vt/ballot/1';

/** How many attempts a DKG gets before it fails (upstream `DKG_MAX_ATTEMPTS`). */
export const DKG_MAX_ATTEMPTS = 3;
/** How long a round may stay open before its silent keyholders are flagged (upstream: 24 h). */
export const DKG_ROUND_MS = 24 * 60 * 60 * 1000;

export interface CommitmentBody {
  readonly election: string;
  readonly attempt: number;
  readonly commitment: DkgCommitment;
  readonly transportKey: string;
}

/** Round 0: the digest of the round-1 body a keyholder will reveal (`revealDigest`). */
export interface CommitBody {
  readonly election: string;
  readonly attempt: number;
  readonly digest: string;
}

/** Round 3: every share to this keyholder opened and matched. */
export interface AckBody {
  readonly election: string;
  readonly attempt: number;
}

/** What a round-0 digest binds: the commitment and the transport key, in canonical JSON. */
export const revealDigest = (b: Pick<CommitmentBody, 'commitment' | 'transportKey'>): string =>
  sha256Hex(new TextEncoder().encode(canonicalJson([b.commitment, b.transportKey])));

export interface ShareBody {
  readonly election: string;
  readonly attempt: number;
  readonly to: string;
  readonly box: SealedBox;
}

export interface ComplaintBody {
  readonly election: string;
  readonly attempt: number;
  readonly against: string;
  /** The complainant's transport secret for this attempt, so anyone can open the share and judge. */
  readonly transportSecret: string;
}

export interface KeyBody {
  readonly election: string;
  readonly attempt: number;
  readonly groupKey: string;
  readonly verifyingShares: Readonly<Record<string, string>>;
}

export interface ReleaseBody {
  readonly election: string;
  readonly share: KeyShare;
}

const of = <B>(log: PenLog, concept: string, electionId: string): Rec<B>[] =>
  log
    .records()
    .filter(
      (r) => r.concept === concept && (r.body as { election?: string }).election === electionId,
    )
    .sort((a, b) => a.stamp - b.stamp || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) as Rec<B>[];

/** The records of one attempt by its participants, each keyholder's first per kind and recipient. */
interface Attempt {
  readonly n: number;
  readonly live: readonly string[];
  readonly commits: ReadonlyMap<string, Rec<CommitBody>>;
  readonly commitments: ReadonlyMap<string, Rec<CommitmentBody>>;
  readonly shares: readonly Rec<ShareBody>[];
  readonly complaints: readonly Rec<ComplaintBody>[];
  readonly acks: ReadonlyMap<string, Rec<AckBody>>;
  readonly keys: readonly Rec<KeyBody>[];
  readonly results: readonly Rec<KeyBody>[];
}

function attemptOf(log: PenLog, id: string, n: number, live: readonly string[]): Attempt {
  const mine = <B extends { attempt: number }>(concept: Parameters<typeof key>[0]): Rec<B>[] =>
    of<B>(log, key(concept), id).filter((r) => r.body.attempt === n && live.includes(r.author));
  const first = <B extends { attempt: number }>(
    concept: Parameters<typeof key>[0],
  ): Map<string, Rec<B>> => {
    const m = new Map<string, Rec<B>>();
    for (const r of mine<B>(concept)) if (!m.has(r.author)) m.set(r.author, r);
    return m;
  };
  const commits = first<CommitBody>(DKG_COMMIT);
  // A reveal counts only when it hashes to its keyholder's round-0 digest.
  const commitments = new Map<string, Rec<CommitmentBody>>();
  for (const r of mine<CommitmentBody>(DKG_COMMITMENT))
    if (!commitments.has(r.author) && commits.get(r.author)?.body.digest === revealDigest(r.body))
      commitments.set(r.author, r);
  const shares: Rec<ShareBody>[] = [];
  for (const r of mine<ShareBody>(DKG_SHARE))
    if (
      live.includes(r.body.to) &&
      !shares.some((x) => x.author === r.author && x.body.to === r.body.to)
    )
      shares.push(r);
  const complaints = mine<ComplaintBody>(DKG_COMPLAINT).filter((r) =>
    live.includes(r.body.against),
  );
  return {
    n,
    live,
    commits,
    commitments,
    shares,
    complaints,
    acks: first<AckBody>(DKG_ACK),
    keys: mine<KeyBody>(ELECTION_KEY),
    results: mine<KeyBody>(DKG_RESULT),
  };
}

/**
 * Who a complaint shows was wrong: the dealer when the share it sent does not open with the revealed
 * secret or does not match its commitment, else the complainant (a false complaint, or a secret that
 * is not the one its commitment named).
 */
export function complaintVerdict(a: Attempt, c: Rec<ComplaintBody>): string {
  const mine = a.commitments.get(c.author);
  const dealer = a.commitments.get(c.body.against);
  const share = a.shares.find((s) => s.author === c.body.against && s.body.to === c.author);
  if (!mine || !dealer || !share) return c.author;
  let pub: string;
  try {
    pub = transportPublicKey(c.body.transportSecret);
  } catch {
    return c.author;
  }
  if (pub !== mine.body.transportKey) return c.author;
  const opened = openWith(c.body.transportSecret, share.body.box, SHARE_INFO);
  if (!opened) return c.body.against;
  return dealtShareValid(dealer.body.commitment, c.author, new TextDecoder().decode(opened))
    ? c.author
    : c.body.against;
}

export type KeyPhase =
  | {
      readonly phase:
        'committing' | 'revealing' | 'sharing' | 'acknowledging' | 'confirming' | 'publishing';
      readonly attempt: number;
      readonly participants: readonly string[];
      readonly waiting: readonly string[];
      /** Keyholders silent past the round deadline: a flag for officers, never an action (upstream 62-139). */
      readonly late: readonly string[];
    }
  | { readonly phase: 'failed'; readonly reason: string; readonly left: readonly string[] }
  | {
      readonly phase: 'ready';
      readonly attempt: number;
      readonly participants: readonly string[];
      readonly key: KeyBody;
    };

/**
 * Where the DKG stands, read from the log alone: the same records give the same phase in any order
 * (F7). Attempts run in turn. A complaint ends its attempt; whoever it shows was wrong is left out
 * of every later attempt. With fewer than k (or 2) keyholders left, or `DKG_MAX_ATTEMPTS` attempts
 * ended, the DKG fails. Within an attempt: everyone commits to a digest, then reveals, then seals a
 * share to everyone else, then acknowledges the shares to it, then states the group key; it exists
 * only when all state the same one, and is ready once that key is published.
 *
 * `now`, when given, only flags keyholders a round has waited on past `DKG_ROUND_MS` since it
 * opened. The round's opening is the last record of the round before (the election itself for the
 * first), as its authors stamped it, so the flag is advisory, as upstream's is (62-139): it never
 * ends an attempt or leaves anyone out. Officers decide what to do about a silent keyholder.
 */
export function keyPhase(log: PenLog, e: ElectionBody, id: string, now?: number): KeyPhase {
  const out = new Set<string>();
  // An election known only from its proposal has no opening record: no round is late until one opens.
  let opened = log.records().find((r) => r.id === id)?.stamp ?? -Infinity;
  for (let n = 1; n <= DKG_MAX_ATTEMPTS; n++) {
    const live = e.keyholders.filter((k) => !out.has(k));
    if (live.length < Math.max(2, e.keyholderNeed))
      return { phase: 'failed', reason: 'too few keyholders left to reach k', left: live };
    const a = attemptOf(log, id, n, live);
    if (a.complaints.length > 0) {
      for (const c of a.complaints) out.add(complaintVerdict(a, c));
      opened = Math.max(
        opened,
        ...[...a.commitments.values(), ...a.shares, ...a.complaints].map((r) => r.stamp),
      );
      continue;
    }
    const missing = (have: (k: string) => boolean) => live.filter((k) => !have(k));
    const waiting = (
      phase: Exclude<KeyPhase['phase'], 'failed' | 'ready'>,
      who: readonly string[],
      since: number,
    ): KeyPhase => ({
      phase,
      attempt: n,
      participants: live,
      waiting: who,
      late:
        now !== undefined && Number.isFinite(since) && now - since > (e.dkgRoundMs ?? DKG_ROUND_MS)
          ? who
          : [],
    });
    const latest = (since: number, rs: Iterable<Rec>): number =>
      Math.max(since, ...[...rs].map((r) => r.stamp));
    const notCommitted = missing((k) => a.commits.has(k));
    if (notCommitted.length > 0) return waiting('committing', notCommitted, opened);
    const committedAt = latest(opened, a.commits.values());
    const notRevealed = missing((k) => a.commitments.has(k));
    if (notRevealed.length > 0) return waiting('revealing', notRevealed, committedAt);
    const revealedAt = latest(committedAt, a.commitments.values());
    const sentAll = (k: string) =>
      live.every((to) => to === k || a.shares.some((s) => s.author === k && s.body.to === to));
    const notShared = missing(sentAll);
    if (notShared.length > 0) return waiting('sharing', notShared, revealedAt);
    const sharedAt = latest(revealedAt, a.shares);
    const notAcked = missing((k) => a.acks.has(k));
    if (notAcked.length > 0) return waiting('acknowledging', notAcked, sharedAt);
    const ackedAt = latest(sharedAt, a.acks.values());
    const keys = new Map<string, Rec<KeyBody>>();
    for (const r of a.keys) {
      const had = keys.get(r.author);
      if (had && had.id !== r.id)
        return { phase: 'failed', reason: `${r.author} stated two keys`, left: live };
      keys.set(r.author, r);
    }
    const statement = (b: KeyBody): string => canonicalJson([b.groupKey, b.verifyingShares]);
    const statements = [...keys.values()].map((r) => statement(r.body));
    if (new Set(statements).size > 1)
      return { phase: 'failed', reason: 'keyholders derived different keys', left: live };
    const notConfirmed = missing((k) => keys.has(k));
    if (notConfirmed.length > 0) return waiting('confirming', notConfirmed, ackedAt);
    const first = [...keys.values()][0] as Rec<KeyBody>;
    const published = a.results.find((r) => statement(r.body) === statement(first.body));
    if (!published) return waiting('publishing', live, latest(ackedAt, keys.values()));
    return { phase: 'ready', attempt: n, participants: live, key: first.body };
  }
  return {
    phase: 'failed',
    reason: `every one of ${DKG_MAX_ATTEMPTS} attempts ended in a complaint`,
    left: e.keyholders.filter((k) => !out.has(k)),
  };
}

/** The election key, once every keyholder of an attempt states the same one (F7). */
export function electionKey(log: PenLog, e: ElectionBody, id: string): KeyBody | null {
  const p = keyPhase(log, e, id);
  return p.phase === 'ready' ? p.key : null;
}

/**
 * A keyholder, holding its own DKG state and transport secret for the attempt it is in. `step` reads
 * the log and returns the records this keyholder owes next, if any: its commitment, its sealed
 * shares, a complaint against a dealer whose share does not check, or its key statement. A new
 * attempt starts it afresh.
 */
export class Keyholder {
  #attempt = 0;
  #state: DkgState | null = null;
  #transport: { secret: string; publicKey: string } | null = null;
  #reveal: CommitmentBody | null = null;
  #result: { share: KeyShare; groupKey: string; verifyingShares: Record<string, string> } | null =
    null;
  #share: KeyShare | null = null;
  #keyAttempt = 0;

  constructor(
    readonly name: string,
    readonly election: ElectionBody,
    readonly electionId: string,
  ) {
    if (!election.keyholders.includes(name))
      throw new Error(`${name} is not a keyholder of this election`);
  }

  /** Whether this keyholder holds its share of the attempt's key. */
  get hasShare(): boolean {
    return this.#share !== null;
  }

  /** The share this keyholder holds and the attempt it belongs to, for its device to keep. */
  get kept(): { readonly share: KeyShare; readonly attempt: number } | null {
    return this.#share ? { share: this.#share, attempt: this.#keyAttempt } : null;
  }

  /** A keyholder its device restored after a restart, holding the share it kept. */
  static restored(
    name: string,
    election: ElectionBody,
    electionId: string,
    kept: { readonly share: KeyShare; readonly attempt: number },
  ): Keyholder {
    const h = new Keyholder(name, election, electionId);
    h.#share = kept.share;
    h.#keyAttempt = kept.attempt;
    return h;
  }

  /**
   * The round this keyholder would post next, without posting it: `null` when nothing is due, so a
   * caller can learn there is nothing to sign before it asks for the key that signs.
   */
  due(log: PenLog): 0 | 1 | 2 | 3 | 4 | 'publish' | null {
    const p = keyPhase(log, this.election, this.electionId);
    if (p.phase === 'failed' || p.phase === 'ready' || !p.participants.includes(this.name))
      return null;
    const n = p.attempt;
    const a = attemptOf(log, this.electionId, n, p.participants);
    const fresh = n !== this.#attempt;
    const live = p.participants;
    if (!a.commits.has(this.name)) return fresh || !this.#state ? 0 : null;
    if (fresh || !this.#reveal) return null; // a round 0 from another device: not ours to continue
    if (a.commits.size < live.length) return null;
    if (!a.commitments.has(this.name)) return 1;
    if (a.commitments.size < live.length) return null;
    if (!a.shares.some((s) => s.author === this.name)) return 2;
    if (a.acks.has(this.name) || a.complaints.some((c) => c.author === this.name)) {
      if (a.acks.size < live.length) return null;
      if (!a.keys.some((k) => k.author === this.name)) return this.#result ? 4 : null;
      return p.phase === 'publishing' && a.keys.length >= live.length ? 'publish' : null;
    }
    const others = live.filter((k) => k !== this.name);
    const toMe = others.filter((k) =>
      a.shares.some((x) => x.author === k && x.body.to === this.name),
    );
    return toMe.length < others.length ? null : 3;
  }

  step(log: PenLog, at: number): Rec[] {
    const e = this.election;
    const id = this.electionId;
    const p = keyPhase(log, e, id);
    if (p.phase === 'failed' || p.phase === 'ready') return [];
    if (!p.participants.includes(this.name)) return [];
    if (p.attempt !== this.#attempt) {
      this.#attempt = p.attempt;
      this.#state = null;
      this.#transport = null;
      this.#reveal = null;
      this.#result = null;
    }
    const n = p.attempt;
    const live = p.participants;
    const a = attemptOf(log, id, n, live);
    const due = this.due(log);
    if (due === 0) {
      const r1 = dkgRound1(this.name, e.keyholderNeed, live.length);
      this.#state = r1.state;
      this.#transport = transportKeyPair();
      this.#reveal = {
        election: id,
        attempt: n,
        commitment: r1.commitment,
        transportKey: this.#transport.publicKey,
      };
      return [
        record<CommitBody>({
          concept: key(DKG_COMMIT),
          author: this.name,
          stamp: at,
          entity: `${id}/dkg/${n}/${this.name}/commit`,
          body: { election: id, attempt: n, digest: revealDigest(this.#reveal) },
        }),
      ];
    }
    if (due === 1)
      return [
        record<CommitmentBody>({
          concept: key(DKG_COMMITMENT),
          author: this.name,
          stamp: at,
          entity: `${id}/dkg/${n}/${this.name}`,
          body: this.#reveal as CommitmentBody,
        }),
      ];
    if (due === null || !this.#state || !this.#transport) return [];
    const others = live.filter((k) => k !== this.name);
    const commitmentOf = (k: string) => (a.commitments.get(k) as Rec<CommitmentBody>).body;
    if (due === 2) {
      const owed = dkgRound2(
        this.#state,
        others.map((k) => commitmentOf(k).commitment),
      );
      return others.map((k) => {
        const share = owed[commitmentOf(k).commitment.identifier];
        if (!share) throw new Error(`no share owed to ${k}`);
        return record<ShareBody>({
          concept: key(DKG_SHARE),
          author: this.name,
          stamp: at,
          entity: `${id}/dkg/${n}/${this.name}/${k}`,
          body: {
            election: id,
            attempt: n,
            to: k,
            box: sealTo(commitmentOf(k).transportKey, new TextEncoder().encode(share), SHARE_INFO),
          },
        });
      });
    }
    if (due === 3) {
      const toMe = new Map<string, string>();
      const bad: string[] = [];
      for (const k of others) {
        const s = a.shares.find((x) => x.author === k && x.body.to === this.name);
        if (!s) continue;
        const opened = openWith(this.#transport.secret, s.body.box, SHARE_INFO);
        const share = opened ? new TextDecoder().decode(opened) : null;
        if (share !== null && dealtShareValid(commitmentOf(k).commitment, this.name, share))
          toMe.set(commitmentOf(k).commitment.identifier, share);
        else bad.push(k);
      }
      if (bad.length > 0)
        return bad.map((k) =>
          record<ComplaintBody>({
            concept: key(DKG_COMPLAINT),
            author: this.name,
            stamp: at,
            entity: `${id}/dkg/${n}/complaint/${this.name}/${k}`,
            body: {
              election: id,
              attempt: n,
              against: k,
              transportSecret: (this.#transport as { secret: string }).secret,
            },
          }),
        );
      const result = dkgRound3(
        this.#state,
        others.map((k) => commitmentOf(k).commitment),
        Object.fromEntries(toMe),
      );
      this.#result = {
        share: result.share,
        groupKey: result.groupKey,
        verifyingShares: result.verifyingShares,
      };
      return [
        record<AckBody>({
          concept: key(DKG_ACK),
          author: this.name,
          stamp: at,
          entity: `${id}/dkg/${n}/${this.name}/ack`,
          body: { election: id, attempt: n },
        }),
      ];
    }
    if (due === 4 && this.#result) {
      this.#share = this.#result.share;
      this.#keyAttempt = n;
      return [
        record<KeyBody>({
          concept: key(ELECTION_KEY),
          author: this.name,
          stamp: at,
          entity: `${id}/key/${n}/${this.name}`,
          refs: [{ role: 'cosigns', target: id }],
          body: {
            election: id,
            attempt: n,
            groupKey: this.#result.groupKey,
            verifyingShares: this.#result.verifyingShares,
          },
        }),
      ];
    }
    if (due === 'publish') {
      const k = a.keys[0] as Rec<KeyBody>;
      return [
        record<KeyBody>({
          concept: key(DKG_RESULT),
          author: this.name,
          stamp: at,
          entity: `${id}/key/${n}`,
          body: k.body,
        }),
      ];
    }
    return [];
  }

  /** This keyholder's release, once polls closed are witnessed in its log (F6); throws before. */
  release(log: PenLog, at: number): Rec<ReleaseBody> {
    const closed = witnessedAt(log, this.election, this.electionId, 'polls_closed');
    if (closed === null) throw new Error('polls closed are not witnessed yet: no release');
    const p = keyPhase(log, this.election, this.electionId);
    if (!this.#share || p.phase !== 'ready' || p.attempt !== this.#keyAttempt)
      throw new Error('this keyholder holds no share of the election key');
    return record<ReleaseBody>({
      concept: key(KEY_RELEASE),
      author: this.name,
      stamp: Math.max(at, closed),
      entity: `${this.electionId}/release/${this.name}`,
      body: { election: this.electionId, share: this.#share },
    });
  }
}

/** The DKG identifier a keyholder's released share carries. */
export const identifierOf = dkgIdentifier;

/**
 * The election secret from the released shares, or `null`: no key, polls closed not witnessed, or
 * fewer than k good shares released at or after the witnessed close (F6, F8).
 */
export function releasedSecret(log: PenLog, e: ElectionBody, id: string): Uint8Array | null {
  const p = keyPhase(log, e, id);
  const closed = witnessedAt(log, e, id, 'polls_closed');
  if (p.phase !== 'ready' || closed === null) return null;
  const shares = of<ReleaseBody>(log, key(KEY_RELEASE), id)
    .filter((r) => p.participants.includes(r.author) && r.stamp >= closed)
    .filter((r) => r.body.share.identifier === dkgIdentifier(r.author))
    .map((r) => r.body.share);
  return combineShares(
    shares,
    e.keyholderNeed,
    p.participants.length,
    p.key.groupKey,
    p.key.verifyingShares,
  );
}

/** Released shares and how many are needed, for the `keyholders` read verb. */
export function releaseCount(
  log: PenLog,
  e: ElectionBody,
  id: string,
): { released: number; need: number } {
  const authors = new Set(
    of<ReleaseBody>(log, key(KEY_RELEASE), id)
      .filter((r) => e.keyholders.includes(r.author))
      .map((r) => r.author),
  );
  return { released: authors.size, need: e.keyholderNeed };
}

/**
 * Each block's votes, opened once (count once): by the released secret's digest and the digest of
 * the votes, their election and their ballot, so a read that counts again reuses what an earlier
 * one opened instead of decrypting every vote again. Both digests cover everything `openVote`
 * reads, so a hit is exactly what opening again would give. The map is cleared when it fills.
 */
const openedVotes = new Map<string, readonly (string | null)[]>();
const OPENED_MAX = 100_000;

/** The votes of one block, opened with `secret`, as `openVote` opens each. */
export function openVotes(
  secret: Uint8Array,
  votes: readonly string[],
  electionId: string,
  ballot: string,
): readonly (string | null)[] {
  const k = `${sha256Hex(secret)}\u0000${sha256Hex(new TextEncoder().encode(canonicalJson({ votes, electionId, ballot })))}`;
  let out = openedVotes.get(k);
  if (out === undefined) {
    out = votes.map((v) => openVote(secret, v, electionId, ballot));
    if (openedVotes.size >= OPENED_MAX) openedVotes.clear();
    openedVotes.set(k, out);
  }
  return out;
}

const sealedText = (electionId: string, ballot: string, choice: string): Uint8Array =>
  new TextEncoder().encode(JSON.stringify({ electionId, ballot, choice }));

/** The bytes a choice takes once it is written to be sealed. */
export const choiceBytes = (electionId: string, ballot: string, choice: string): number =>
  sealedText(electionId, ballot, choice).length;

/**
 * A vote as a block carries it: sealed to the election key, bound to its election and ballot. With
 * `pad`, spaces fill it to that many bytes, so its length does not tell one choice from another.
 */
export function sealVote(
  groupKey: string,
  electionId: string,
  ballot: string,
  choice: string,
  pad = 0,
): string {
  const text = sealedText(electionId, ballot, choice);
  if (pad > 0 && text.length > pad) throw new Error('a choice longer than its ballot allows');
  const plain = new Uint8Array(Math.max(pad, text.length)).fill(0x20);
  plain.set(text);
  const box = sealTo(groupKey, plain, BALLOT_INFO);
  return `${box.epk}.${box.nonce}.${box.ct}`;
}

/** The choice in a sealed vote, or `null` if it does not open or names another election or ballot. */
export function openVote(
  secret: Uint8Array,
  sealed: string,
  electionId: string,
  ballot: string,
): string | null {
  const [epk, nonce, ct] = sealed.split('.');
  if (!epk || !nonce || !ct) return null;
  const pt = openSealed(secret, { epk, nonce, ct }, BALLOT_INFO);
  if (!pt) return null;
  try {
    const v = JSON.parse(new TextDecoder().decode(pt)) as {
      electionId?: unknown;
      ballot?: unknown;
      choice?: unknown;
    };
    return v.electionId === electionId && v.ballot === ballot && typeof v.choice === 'string'
      ? v.choice
      : null;
  } catch {
    return null;
  }
}
