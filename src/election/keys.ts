/**
 * The election key (plan track 4; laws F6, F7, F8; upstream `doc/election.md` §keyholders).
 *
 * The election names its keyholders and k, how many released shares rebuild its key. Before
 * casting opens the keyholders run a dealerless DKG through records:
 *
 *   1. each publishes a commitment and a fresh transport key (`DKG_COMMITMENT`);
 *   2. once it holds every other keyholder's commitment, each seals to every other keyholder the
 *      share it owes them (`DKG_SHARE`), readable by that recipient alone;
 *   3. once it holds a share from every other keyholder, each derives the group key and publishes
 *      it (`ELECTION_KEY`).
 *
 * The key exists only when every keyholder has published the same group key and verifying shares,
 * and none another (F7). It is a fold over the log, so every party reads the same phase from the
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
  dkgIdentifier,
  dkgRound1,
  dkgRound2,
  dkgRound3,
  openWith,
  sealTo,
  transportKeyPair,
  type DkgCommitment,
  type DkgState,
  type KeyShare,
  type SealedBox,
} from '@cosys/crypto';
import type { PenLog, Rec } from '@cosys/meta';

import { DKG_COMMITMENT, DKG_SHARE, ELECTION_KEY, KEY_RELEASE, key } from '../concepts';
import { canonicalJson, record } from '../records';
import type { ElectionBody } from './election';
import { witnessedAt } from './witness';

export const SHARE_INFO = 'cosys-vt/dkg-share/1';
export const BALLOT_INFO = 'cosys-vt/ballot/1';

export interface CommitmentBody {
  readonly election: string;
  readonly commitment: DkgCommitment;
  readonly transportKey: string;
}

export interface ShareBody {
  readonly election: string;
  readonly to: string;
  readonly box: SealedBox;
}

export interface KeyBody {
  readonly election: string;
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
    .sort((a, b) => (a.id < b.id ? -1 : 1)) as Rec<B>[];

/** Each keyholder's first commitment, by keyholder. Later ones are ignored. */
function commitments(log: PenLog, e: ElectionBody, id: string): Map<string, Rec<CommitmentBody>> {
  const out = new Map<string, Rec<CommitmentBody>>();
  for (const r of of<CommitmentBody>(log, key(DKG_COMMITMENT), id).sort(
    (a, b) => a.stamp - b.stamp,
  ))
    if (e.keyholders.includes(r.author) && !out.has(r.author)) out.set(r.author, r);
  return out;
}

export type KeyPhase =
  | { readonly phase: 'committing'; readonly waiting: readonly string[] }
  | { readonly phase: 'sharing'; readonly waiting: readonly string[] }
  | { readonly phase: 'confirming'; readonly waiting: readonly string[] }
  | { readonly phase: 'failed'; readonly reason: string }
  | { readonly phase: 'ready'; readonly key: KeyBody };

/** Where the DKG stands, read from the log alone: the same records give the same phase (F7). */
export function keyPhase(log: PenLog, e: ElectionBody, id: string): KeyPhase {
  const c = commitments(log, e, id);
  const missing = (have: (k: string) => boolean) => e.keyholders.filter((k) => !have(k));
  const notCommitted = missing((k) => c.has(k));
  if (notCommitted.length > 0) return { phase: 'committing', waiting: notCommitted };
  const shares = of<ShareBody>(log, key(DKG_SHARE), id);
  const sentAll = (k: string) =>
    e.keyholders.every((to) => to === k || shares.some((s) => s.author === k && s.body.to === to));
  const notShared = missing(sentAll);
  if (notShared.length > 0) return { phase: 'sharing', waiting: notShared };
  const keys = new Map<string, Rec<KeyBody>>();
  for (const r of of<KeyBody>(log, key(ELECTION_KEY), id))
    if (e.keyholders.includes(r.author)) {
      const had = keys.get(r.author);
      if (had && had.id !== r.id) return { phase: 'failed', reason: `${r.author} stated two keys` };
      keys.set(r.author, r);
    }
  const statements = [...keys.values()].map((r) =>
    canonicalJson([r.body.groupKey, r.body.verifyingShares]),
  );
  if (new Set(statements).size > 1)
    return { phase: 'failed', reason: 'keyholders derived different keys' };
  const notConfirmed = missing((k) => keys.has(k));
  if (notConfirmed.length > 0) return { phase: 'confirming', waiting: notConfirmed };
  const first = [...keys.values()][0] as Rec<KeyBody>;
  return { phase: 'ready', key: first.body };
}

/** The election key, once every keyholder states the same one (F7). */
export function electionKey(log: PenLog, e: ElectionBody, id: string): KeyBody | null {
  const p = keyPhase(log, e, id);
  return p.phase === 'ready' ? p.key : null;
}

/**
 * A keyholder, holding its own DKG state and transport secret. `step` reads the log and returns the
 * records this keyholder owes next, if any: its commitment, its sealed shares, or its key statement.
 */
export class Keyholder {
  #state: DkgState | null = null;
  #transport: { secret: string; publicKey: string } | null = null;
  #share: KeyShare | null = null;

  constructor(
    readonly name: string,
    readonly election: ElectionBody,
    readonly electionId: string,
  ) {
    if (!election.keyholders.includes(name))
      throw new Error(`${name} is not a keyholder of this election`);
  }

  step(log: PenLog, at: number): Rec[] {
    const e = this.election;
    const id = this.electionId;
    const n = e.keyholders.length;
    const c = commitments(log, e, id);
    const mine = c.get(this.name);
    if (!mine) {
      if (this.#state) return []; // published, not yet arrived back
      const r1 = dkgRound1(this.name, e.keyholderNeed, n);
      this.#state = r1.state;
      this.#transport = transportKeyPair();
      return [
        record<CommitmentBody>({
          concept: key(DKG_COMMITMENT),
          author: this.name,
          stamp: at,
          entity: `${id}/dkg/${this.name}`,
          body: {
            election: id,
            commitment: r1.commitment,
            transportKey: this.#transport.publicKey,
          },
        }),
      ];
    }
    if (!this.#state || !this.#transport) return []; // a commitment from another device: not ours to continue
    if (c.size < n) return [];
    const others = e.keyholders.filter((k) => k !== this.name);
    const shares = of<ShareBody>(log, key(DKG_SHARE), id);
    const out: Rec[] = [];
    if (!shares.some((s) => s.author === this.name)) {
      const owed = dkgRound2(
        this.#state,
        others.map((k) => (c.get(k) as Rec<CommitmentBody>).body.commitment),
      );
      for (const k of others) {
        const to = c.get(k) as Rec<CommitmentBody>;
        const share = owed[to.body.commitment.identifier];
        if (!share) throw new Error(`no share owed to ${k}`);
        out.push(
          record<ShareBody>({
            concept: key(DKG_SHARE),
            author: this.name,
            stamp: at,
            entity: `${id}/dkg/${this.name}/${k}`,
            body: {
              election: id,
              to: k,
              box: sealTo(to.body.transportKey, new TextEncoder().encode(share), SHARE_INFO),
            },
          }),
        );
      }
      return out;
    }
    if (this.#share) return [];
    const toMe = new Map<string, string>();
    for (const s of shares) {
      if (s.body.to !== this.name || toMe.has(s.author)) continue;
      const opened = openWith(this.#transport.secret, s.body.box, SHARE_INFO);
      const from = c.get(s.author);
      if (opened && from)
        toMe.set(from.body.commitment.identifier, new TextDecoder().decode(opened));
    }
    if (toMe.size < others.length) return [];
    const result = dkgRound3(
      this.#state,
      others.map((k) => (c.get(k) as Rec<CommitmentBody>).body.commitment),
      Object.fromEntries(toMe),
    );
    this.#share = result.share;
    return [
      record<KeyBody>({
        concept: key(ELECTION_KEY),
        author: this.name,
        stamp: at,
        entity: `${id}/key/${this.name}`,
        refs: [{ role: 'cosigns', target: id }],
        body: { election: id, groupKey: result.groupKey, verifyingShares: result.verifyingShares },
      }),
    ];
  }

  /** This keyholder's release, once polls closed are witnessed in its log (F6); throws before. */
  release(log: PenLog, at: number): Rec<ReleaseBody> {
    const closed = witnessedAt(log, this.election, this.electionId, 'polls_closed');
    if (closed === null) throw new Error('polls closed are not witnessed yet: no release');
    if (!this.#share) throw new Error('this keyholder holds no share');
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
  const k = electionKey(log, e, id);
  const closed = witnessedAt(log, e, id, 'polls_closed');
  if (!k || closed === null) return null;
  const shares = of<ReleaseBody>(log, key(KEY_RELEASE), id)
    .filter((r) => e.keyholders.includes(r.author) && r.stamp >= closed)
    .filter((r) => r.body.share.identifier === dkgIdentifier(r.author))
    .map((r) => r.body.share);
  return combineShares(shares, e.keyholderNeed, e.keyholders.length, k.groupKey, k.verifyingShares);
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

/** A vote as a block carries it: sealed to the election key, bound to its election and ballot. */
export function sealVote(
  groupKey: string,
  electionId: string,
  ballot: string,
  choice: string,
): string {
  const box = sealTo(
    groupKey,
    new TextEncoder().encode(JSON.stringify({ electionId, ballot, choice })),
    BALLOT_INFO,
  );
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
  const pt = openWith(secret, { epk, nonce, ct }, BALLOT_INFO);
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
