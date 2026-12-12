/**
 * A voter's saved vote (plan 2.2, track 5): the vote `cast` builds and signs, kept on the voter's
 * own peer until `send` pools it (upstream `workflows` `voter/vote-casting.ts` `castVote`,
 * `voter/vote-record-store.ts` and `voter/vote-receipt.ts`, read at a8b3835).
 *
 * The record is local working state under ADR-0001 §4, never a pen record: it holds the voter's
 * choices and nonces, which no one else may read. It is sealed under the voter's approval token, as
 * upstream seals it under the CLI's token-derived wrap key, so reading it back (`receipt`) asks for
 * the token again. Beside the sealed record sits a marker any call may read without the token: the
 * election, its revision and when the vote was saved, which is what says a vote exists and whether
 * it is stale.
 *
 * Each version is its own file, `votes/<election>/r<revision>.json` (0600) in the peer's
 * directory, made once and never written again (pen only, law E3): a vote for the election's
 * current revision is `saved`; one for an earlier revision is `stale`, and `cast` adds the version
 * for the current revision beside it. The latest revision's file is the vote.
 *
 * @module
 */

import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { bytesToHex, hexToBytes, randomBytes, sha256Bytes, sign } from '@cosys/crypto';

import type { Peer } from '../daemon/peer';
import type { Vault } from '../vault';

/** The peer's own directory, where its `secrets/` and `votes/` sit. */
export const peerDirOf = (peer: Pick<Peer, 'secretsDir'>): string => dirname(peer.secretsDir);

/** One ballot's answers, as upstream's `VoteEntry` keeps them. */
export interface VoteEntry {
  readonly ballotId: string;
  readonly answers: readonly { readonly questionCode: string; readonly optionCodes: string[] }[];
  /** 32 random bytes as hex: what makes two identical votes different once pooled. */
  readonly nonce: string;
}

export interface VoteRecord {
  readonly v: 1;
  readonly electionId: string;
  readonly electionRevision: number;
  readonly savedAt: string;
  readonly votes: readonly VoteEntry[];
  readonly voter: {
    readonly registrantId: string;
    readonly deviceKey: string;
    /** The device key's signature over `voterDigest` of this record. */
    readonly signature: string;
  };
}

export interface VoteMarker {
  readonly electionId: string;
  readonly electionRevision: number;
  readonly savedAt: string;
  readonly ballots: readonly string[];
}

export type Loaded =
  | { readonly kind: 'none' }
  | { readonly kind: 'unreadable' }
  | { readonly kind: 'saved' | 'stale'; readonly marker: VoteMarker; readonly box: Uint8Array };

const ELECTION = /^[A-Za-z0-9._-]{1,128}$/;
const VERSION = /^r(\d{1,9})\.json$/;
const label = (electionId: string): string => `vote/${electionId}`;
const dirOf = (peerDir: string, electionId: string): string => {
  if (!ELECTION.test(electionId)) throw new Error('not an election id');
  return join(peerDir, 'votes', electionId);
};

/** What the device key signs: the voter, the election and each ballot's answers with its nonce. */
export function voterDigest(
  r: Omit<VoteRecord, 'voter' | 'savedAt'> & {
    readonly voter: Omit<VoteRecord['voter'], 'signature'>;
  },
): Uint8Array {
  const canonical = JSON.stringify([
    r.v,
    r.electionId,
    r.electionRevision,
    r.voter.registrantId,
    r.voter.deviceKey,
    r.votes.map((x) => [
      x.ballotId,
      x.nonce,
      x.answers.map((a) => [a.questionCode, a.optionCodes]),
    ]),
  ]);
  return sha256Bytes(new TextEncoder().encode(canonical));
}

/** A fresh vote nonce. */
export const voteNonce = (): string => bytesToHex(randomBytes(32));

/** Signs a vote with the device key. */
export function signVote(
  unsigned: Omit<VoteRecord, 'voter'> & { readonly voter: Omit<VoteRecord['voter'], 'signature'> },
  secret: Uint8Array,
): VoteRecord {
  const signature = bytesToHex(sign(voterDigest(unsigned), secret));
  return { ...unsigned, voter: { ...unsigned.voter, signature } };
}

/** The vote saved for an election on this peer, without the token: `none`, `saved`, `stale` or `unreadable`. */
export function loadVote(peerDir: string, electionId: string, revision: number | null): Loaded {
  let names: string[];
  try {
    names = readdirSync(dirOf(peerDir, electionId));
  } catch (e) {
    return (e as { code?: unknown }).code === 'ENOENT' ? { kind: 'none' } : { kind: 'unreadable' };
  }
  const latest = names
    .map((n) => VERSION.exec(n))
    .filter((m): m is RegExpExecArray => m !== null)
    .sort((x, y) => Number(y[1]) - Number(x[1]))[0];
  if (latest === undefined) return { kind: 'none' };
  try {
    const text = readFileSync(join(dirOf(peerDir, electionId), latest[0]), 'utf8');
    const o = JSON.parse(text) as { marker: VoteMarker; box: string };
    if (o.marker.electionId !== electionId || typeof o.box !== 'string')
      return { kind: 'unreadable' };
    const kind = revision === null || o.marker.electionRevision === revision ? 'saved' : 'stale';
    return { kind, marker: o.marker, box: hexToBytes(o.box) };
  } catch {
    return { kind: 'unreadable' };
  }
}

/** The version a vote for this revision would be saved as already exists. */
export class VoteExists extends Error {}

/** Seals the record under the token and saves it with its marker as a new version, made once. */
export function saveVote(
  peerDir: string,
  vault: Vault,
  token: string | Uint8Array,
  record: VoteRecord,
): VoteMarker {
  const marker: VoteMarker = {
    electionId: record.electionId,
    electionRevision: record.electionRevision,
    savedAt: record.savedAt,
    ballots: record.votes.map((x) => x.ballotId),
  };
  const plain = new TextEncoder().encode(JSON.stringify(record));
  let box: Uint8Array;
  try {
    box = vault.sealData(token, label(record.electionId), plain);
  } finally {
    plain.fill(0);
  }
  const dir = dirOf(peerDir, record.electionId);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    writeFileSync(
      join(dir, `r${record.electionRevision}.json`),
      `${JSON.stringify({ marker, box: bytesToHex(box) })}\n`,
      { mode: 0o600, flag: 'wx' },
    );
  } catch (e) {
    if ((e as { code?: unknown }).code === 'EEXIST') throw new VoteExists();
    throw e;
  }
  return marker;
}

/** Opens a saved vote with the token; throws `TokenRefused` for a wrong token or a broken box. */
export function revealVote(
  vault: Vault,
  token: string | Uint8Array,
  electionId: string,
  box: Uint8Array,
): VoteRecord {
  const plain = vault.openData(token, label(electionId), box);
  try {
    return JSON.parse(new TextDecoder().decode(plain)) as VoteRecord;
  } finally {
    plain.fill(0);
  }
}

/** The choices alone, as upstream writes them to the choice and receipt files: no nonce, no signature. */
export const projection = (r: VoteRecord): string =>
  JSON.stringify(
    r.votes.map((v) => ({
      ballotId: v.ballotId,
      answers: v.answers.map((a) => ({
        questionCode: a.questionCode,
        optionCodes: [...a.optionCodes],
      })),
    })),
  );
