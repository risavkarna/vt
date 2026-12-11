/**
 * Timestamp authorities behind one interface (ADR-0003). Which protocol a real TSA speaks is
 * still open (RFC 3161 responses, or signed stamps from TSAs that are election parties), so vt
 * reads stamps only through this shape, and the tests use doubles of it.
 *
 * A stamp signs a domain-separated message naming the TSA, the digest it witnessed and the time it
 * gives, so a stamp made for one digest never verifies for another. The time of a witness seal is
 * read from verified stamps only (`@cosys/meta`'s `sealCounts`), never from the writer's clock.
 *
 * @module
 */

import { hexToBytes, verifySignature } from '@cosys/crypto';
import type { Attestation } from '@cosys/meta';

export interface Stamp {
  /** The TSA's name, as the election record declares it. */
  readonly tsa: string;
  /** Hex SHA-256 of what was witnessed. */
  readonly digest: string;
  /** The witnessed time, in ms since the epoch. */
  readonly at: number;
  /** Hex Ed25519 signature over `stampMessage`. */
  readonly sig: string;
}

export interface Tsa {
  readonly name: string;
  /** Hex Ed25519 public key. */
  readonly key: string;
  /** Asks for a stamp over `digest`; `now` is the asker's clock, which the TSA does not trust. */
  stamp(digest: string, now: number): Promise<Stamp | null>;
}

export const stampMessage = (tsa: string, digest: string, at: number): Uint8Array =>
  new TextEncoder().encode(`vt/tsa-stamp/1\n${tsa}\n${digest}\n${at}`);

export function stampValid(s: Stamp, key: string): boolean {
  try {
    return verifySignature(hexToBytes(s.sig), stampMessage(s.tsa, s.digest, s.at), hexToBytes(key));
  } catch {
    return false;
  }
}

/**
 * Asks every TSA and keeps the stamps that arrive within `waitMs`, verify under the declared key
 * and witness `digest`. A silent TSA costs the wait, never the outcome.
 */
export async function collectStamps(
  tsas: readonly Tsa[],
  digest: string,
  now: number,
  waitMs: number,
): Promise<Stamp[]> {
  const timeout = <T>(): Promise<T | null> => new Promise((r) => setTimeout(() => r(null), waitMs));
  const answers = await Promise.all(
    tsas.map((t) => Promise.race([t.stamp(digest, now).catch(() => null), timeout<Stamp>()])),
  );
  return answers.filter((s, i): s is Stamp => {
    const t = tsas[i];
    return (
      s !== null &&
      t !== undefined &&
      s.tsa === t.name &&
      s.digest === digest &&
      stampValid(s, t.key)
    );
  });
}

/** Stamps as a witness seal's attestations. */
export const attestations = (stamps: readonly Stamp[]): Attestation[] =>
  stamps.map((s) => ({ by: s.tsa, at: s.at }));
