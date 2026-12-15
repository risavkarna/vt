/**
 * A voter join code (deviation X8, `mint` and `join`): the text an officer hands a voter so the
 * voter's peer can join the network. Upstream's code is a cadre invitation plus the network's
 * founding anchor; vt's carries the same parts in its own terms:
 *
 * - the anchor: the network's id and name, its founding officer's user and key, and the digest of
 *   the founding records (the six `found` writes), which the voter checks what it receives against;
 * - an invitation: a one-key pass the officer's peer minted and holds (`src/cadre.ts`), with its
 *   secret half, so the voter can prove it holds the code; how long it runs and how many it admits;
 * - members: the addresses at which the officer's peer is reached, through its relay.
 *
 * The fingerprint a person compares is upstream's shape, the first eight bytes of the digest as
 * four groups of hex. The wire form is `cosysjoin2.` and unpadded base64url of ASCII JSON; its
 * version is 2, after the upstream code it stands for. The code is a bearer credential: nothing
 * here logs it, and every refusal is a fixed string.
 *
 * @module
 */

import type { Rec } from '@cosys/meta';

import { NETWORK, key } from '../concepts';
import { sha256 } from '../records';

export const JOIN_CODE_PREFIX = 'cosysjoin2.';
export const JOIN_CODE_VERSION = 2;
/** The longest code text a decoder looks at. */
export const MAX_CODE_CHARS = 8192;
/** How many voters one code admits: upstream's `VOTER_INVITE_USES`. */
export const VOTER_INVITE_USES = 1000;
/** How long a code runs: upstream's `VOTER_INVITE_LIFETIME_MS`, 30 days. */
export const VOTER_INVITE_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;

export interface JoinInvitation {
  /** The pass's public half, hex: the author of a join request is its holder. */
  readonly key: string;
  /** The pass's secret half, hex. */
  readonly secret: string;
  readonly expiresAt: number;
  readonly uses: number;
}

export interface JoinCode {
  readonly v: 2;
  readonly network: string;
  readonly networkHash: string;
  readonly name: string;
  readonly digest: string;
  readonly founder: { readonly user: string; readonly key: string };
  readonly invitation: JoinInvitation;
  readonly members: readonly string[];
}

type Body = Readonly<Record<string, unknown>>;
const bodyOf = (r: Rec): Body => r.body as Body;

/**
 * The founding records of a network, among the records held: those its first `NETWORK` record was
 * written with, by the same author at the same stamp.
 */
export function foundingOf(records: readonly Rec[], network: string): Rec[] {
  const first = records
    .filter((r) => r.concept === key(NETWORK) && bodyOf(r).id === network)
    .sort((a, b) => a.stamp - b.stamp || (a.id < b.id ? -1 : 1))[0];
  if (!first) return [];
  return records.filter((r) => r.author === first.author && r.stamp === first.stamp);
}

/** The digest of a set of founding records: SHA-256 over their sorted ids, hex. */
export const digestOf = (founding: readonly Rec[]): string =>
  sha256(JSON.stringify(founding.map((r) => r.id).sort()));

/** Upstream's fingerprint shape: the digest's first eight bytes, as four groups of four hex digits. */
export function fingerprintOf(digest: string): string {
  const hex = digest.slice(0, 16);
  return `${hex.slice(0, 4)} ${hex.slice(4, 8)} ${hex.slice(8, 12)} ${hex.slice(12, 16)}`;
}

const ascii = (x: unknown): string =>
  JSON.stringify(x).replace(
    /[\u007f-￿]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );

export function encodeJoinCode(code: JoinCode): string {
  return JOIN_CODE_PREFIX + Buffer.from(ascii(code), 'ascii').toString('base64url');
}

const HEX64 = /^[0-9a-f]{64}$/;
const HASH = /^[0-9a-f]{32}$/;
const str = (x: unknown, max = 1024): x is string =>
  typeof x === 'string' && x.length > 0 && x.length <= max;
const exactly = (x: unknown, keys: readonly string[]): x is Body =>
  typeof x === 'object' &&
  x !== null &&
  !Array.isArray(x) &&
  Object.keys(x).sort().join() === [...keys].sort().join();

export type Decoded =
  | { readonly ok: true; readonly code: JoinCode; readonly fingerprint: string }
  | { readonly ok: false };

/** A code's content, checked whole, or not a code. */
export function decodeJoinCode(text: unknown): Decoded {
  const no = { ok: false } as const;
  if (typeof text !== 'string') return no;
  const t = text.replace(/\s+/g, '');
  if (t.length > MAX_CODE_CHARS || !t.startsWith(JOIN_CODE_PREFIX)) return no;
  const body = t.slice(JOIN_CODE_PREFIX.length);
  if (!/^[A-Za-z0-9_-]+$/.test(body)) return no;
  let c: unknown;
  try {
    c = JSON.parse(Buffer.from(body, 'base64url').toString('ascii'));
  } catch {
    return no;
  }
  if (
    !exactly(c, [
      'v',
      'network',
      'networkHash',
      'name',
      'digest',
      'founder',
      'invitation',
      'members',
    ])
  )
    return no;
  const f = c.founder;
  const i = c.invitation;
  const ok =
    c.v === JOIN_CODE_VERSION &&
    str(c.network, 128) &&
    typeof c.networkHash === 'string' &&
    HASH.test(c.networkHash) &&
    str(c.name, 256) &&
    typeof c.digest === 'string' &&
    HEX64.test(c.digest) &&
    exactly(f, ['user', 'key']) &&
    str(f.user, 128) &&
    typeof f.key === 'string' &&
    HEX64.test(f.key) &&
    exactly(i, ['key', 'secret', 'expiresAt', 'uses']) &&
    typeof i.key === 'string' &&
    HEX64.test(i.key) &&
    typeof i.secret === 'string' &&
    HEX64.test(i.secret) &&
    Number.isSafeInteger(i.expiresAt) &&
    Number.isSafeInteger(i.uses) &&
    (i.uses as number) >= 1 &&
    Array.isArray(c.members) &&
    c.members.length >= 1 &&
    c.members.length <= 8 &&
    c.members.every((m) => str(m));
  if (!ok) return no;
  const code = c as unknown as JoinCode;
  return { ok: true, code, fingerprint: fingerprintOf(code.digest) };
}
