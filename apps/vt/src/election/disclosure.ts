/**
 * A registrant's selective tier (track 3): the fields a registration answered at the selective
 * tier, each with a salt, committed to one root, so an officer can disclose some fields to an
 * audience and prove the rest are hidden without showing them (upstream's `RegistrantSelective`
 * row and its `setCommit` and `setDisclose`, read at a8b3835).
 *
 * The commitment is vt's own: a leaf's digest is SHA-256 over its domain, name, value and salt;
 * the root is SHA-256 over the domain and the sorted leaf digests. No leaf is stored: each salt is
 * derived from the intake secret that opens the registration, the registrant and the field's name,
 * so the officer who holds that secret gets the same leaves and root at every read, and nobody else
 * can (deviation X8).
 *
 * @module
 */

import { bytesToHex, hkdfSha256, sha256Bytes } from '@cosys/crypto';

const LEAF_DOMAIN = 'vt/selective-leaf/v1';
const SET_DOMAIN = 'vt/selective-set/v1';

export interface SelectiveLeaf {
  readonly name: string;
  readonly value: string;
  readonly salt: string;
}

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

const digest = (parts: readonly string[]): Uint8Array => sha256Bytes(enc(JSON.stringify(parts)));

export const leafDigest = (l: SelectiveLeaf): string =>
  bytesToHex(digest([LEAF_DOMAIN, l.name, l.value, l.salt]));

/** The root of a set of leaves, in any order. */
export const commit = (leaves: readonly SelectiveLeaf[]): string =>
  bytesToHex(digest([SET_DOMAIN, ...leaves.map(leafDigest).sort()]));

/** The leaves named, and the digests of the rest: what `root` lets an audience check. */
export function disclose(
  leaves: readonly SelectiveLeaf[],
  names: readonly string[],
): { disclosed: SelectiveLeaf[]; hidden: string[] } {
  const reveal = new Set(names);
  return {
    disclosed: leaves.filter((l) => reveal.has(l.name)),
    hidden: leaves.filter((l) => !reveal.has(l.name)).map(leafDigest),
  };
}

const SALT_INFO = 'vt/selective-salt/v1';

/** The answers as leaves, each salted from the intake secret that opened them. */
export const saltedWith = (
  intakeSecret: Uint8Array,
  registrant: string,
  details: readonly { readonly name: string; readonly value: unknown }[],
): SelectiveLeaf[] =>
  details.map((d) => ({
    name: d.name,
    value: String(d.value),
    salt: bytesToHex(hkdfSha256(intakeSecret, enc(registrant), enc(`${SALT_INFO}\n${d.name}`), 32)),
  }));
