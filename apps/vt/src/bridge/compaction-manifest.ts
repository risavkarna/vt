/**
 * The compaction manifest (docs/spec/compaction-manifest.md, ADR-0010 amendment of 2026-12-15,
 * issue #852 step 2): a signed, hash-chained description of one Parquet snapshot of finalized
 * strand blocks. This module is the pure part: canonical form, signing, chain verification, and
 * the eligibility check for leaving the hot store. Anchoring a manifest as a store record and
 * dropping originals wait on plan 7.3's persistent bridge store and its finality rule; nothing
 * here touches storage, files, or the network.
 *
 * Signing follows vt's shape for records: a named signer signs domain-separated bytes with its
 * key, a verifier checks against the directory, and an agent key never signs (law H1's family).
 * The vault side is the caller's `signBytes`: whoever holds the secret offers signing and
 * nothing that reads the key (law H7).
 *
 * @module
 */

import { sign, bytesToHex, hexToBytes } from '@cosys/crypto';

import { verifyEd25519 } from '../ed25519';
import { sha256 } from '../records';
import type { Directory } from '../signing';

export interface UnsignedManifest {
  readonly v: 1;
  readonly strand: string;
  /** Hash of the block schema (column names and types) the snapshot was written with. */
  readonly schema: string;
  readonly fromHeight: number;
  readonly toHeight: number;
  readonly rowCount: number;
  /** Hash of the Parquet file bytes. */
  readonly fileHash: string;
  readonly hashAlg: 'sha256';
  /** Hash of the previous manifest for this strand, or `null` for the first. */
  readonly prev: string | null;
  readonly signer: string;
  /** The rollback horizon the compactor believed in: blocks at or below `toHeight` were final. */
  readonly horizon: number;
}

export interface Manifest extends UnsignedManifest {
  readonly signature: string;
}

const DOMAIN = 'cosys-vt/compaction-manifest/1';

/** Canonical JSON: object keys sorted at every depth, so the hash is over the meaning. */
function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
}

/** The bytes a manifest signature covers: domain, then the canonical unsigned manifest. */
export function manifestBytes(m: UnsignedManifest | Manifest): Uint8Array {
  const { signature: _signature, ...unsigned } = m as Manifest;
  return new TextEncoder().encode(`${DOMAIN}\n${canonical(unsigned)}`);
}

/** The manifest hash: SHA-256 of its canonical unsigned form, as other vt hashes spell it. */
export function manifestHash(m: UnsignedManifest | Manifest): string {
  const { signature: _signature, ...unsigned } = m as Manifest;
  return sha256(canonical(unsigned));
}

/** Signs an unsigned manifest. `signBytes` is the vault holder's signing offer. */
export function signManifest(
  signBytes: (bytes: Uint8Array) => string,
  m: UnsignedManifest,
): Manifest {
  return { ...m, signature: signBytes(manifestBytes(m)) };
}

/** A signBytes backed by a secret held in this process (tests, and a daemon's vault holder). */
export function signBytesOf(secret: Uint8Array): (bytes: Uint8Array) => string {
  return (bytes) => bytesToHex(sign(bytes, secret));
}

/** Why a manifest does not verify, or `null` when it does. An agent signer never counts. */
export function manifestRefusal(dir: Directory, m: Manifest): string | null {
  const holder = dir.get(m.signer);
  if (!holder) return `unknown signer ${m.signer}`;
  if (holder.kind === 'agent') return `an agent key never signs a manifest`;
  let ok = false;
  try {
    ok = verifyEd25519(hexToBytes(m.signature), manifestBytes(m), hexToBytes(holder.key));
  } catch {
    return 'bad signature';
  }
  return ok ? null : 'bad signature';
}

function shapeRefusal(m: Manifest): string | null {
  if (m.v !== 1) return 'unknown manifest version';
  if (m.hashAlg !== 'sha256') return 'unknown hash algorithm';
  if (!Number.isInteger(m.fromHeight) || !Number.isInteger(m.toHeight) || m.fromHeight > m.toHeight)
    return 'bad block range';
  if (!Number.isInteger(m.rowCount) || m.rowCount < 1) return 'bad row count';
  if (m.toHeight - m.fromHeight + 1 !== m.rowCount) return 'range and row count disagree';
  if (m.horizon < m.toHeight) return 'horizon does not cover the range';
  return null;
}

/**
 * Why a strand's manifests are not one chain, or `null` when they are: sorted by height, each
 * range continuing the last, each `prev` naming the last manifest's hash, each signature valid.
 */
export function chainRefusal(dir: Directory, manifests: readonly Manifest[]): string | null {
  const sorted = [...manifests].sort((a, b) => a.fromHeight - b.fromHeight);
  let prevHash: string | null = null;
  let prevTo = -1;
  for (const m of sorted) {
    const shape = shapeRefusal(m);
    if (shape) return shape;
    const sig = manifestRefusal(dir, m);
    if (sig) return sig;
    if (m.prev !== prevHash) return 'manifest chain is broken';
    if (m.fromHeight !== prevTo + 1) return 'manifest ranges do not continue';
    prevHash = manifestHash(m);
    prevTo = m.toHeight;
  }
  return null;
}

/**
 * The manifests whose blocks may leave the hot store under a rollback horizon: the design's
 * checks 1 and 3 (anchored, chain-valid, past the horizon). Checks 2 and 4 (file hash and view
 * agreement) belong to the reader and the conformance suite, not to this pure module.
 */
export function compactable(
  dir: Directory,
  manifests: readonly Manifest[],
  horizonHeight: number,
): readonly Manifest[] {
  if (chainRefusal(dir, manifests) !== null) return [];
  return manifests.filter((m) => m.toHeight <= horizonHeight);
}
