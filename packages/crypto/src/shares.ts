import { combine, split } from 'shamir-secret-sharing';

// Hermes has no Web Crypto. The library draws its coefficients from
// `globalThis.crypto.getRandomValues`, which this import installs from expo-crypto on a phone
// (`entropy.native.ts`), as it does for @noble.
import './entropy';

/**
 * Shamir's secret sharing over GF(2^8), for guardian recovery (ADR-03 S11a, decided 2026-11-28).
 *
 * The library is `shamir-secret-sharing` 0.0.4, pinned exactly (ADR-01 §7, added 2026-11-29).
 * It was audited by Cure53 and by Zellic in 2023. Version 0.0.4 draws every coefficient uniformly,
 * the zero byte included, which is the construction whose any `threshold - 1` shares say nothing
 * about the secret; the ADR says what changed since the audits and why we take it.
 *
 * This module is the only place that imports it (ESLint `SHARES_OUTSIDE_CRYPTO`), and it narrows
 * the library's ranges to the ones recovery uses: a secret of 16 to 64 bytes, two to ten shares,
 * and a threshold of at least two, so no single share is ever enough.
 *
 * The library does not check what it reconstructs (its README says so): wrong or mixed shares
 * combine to wrong bytes without an error. Every caller therefore uses the result as an AEAD
 * key, whose tag is the check.
 *
 * @module
 */

export const MIN_SHARES = 2;
export const MAX_SHARES = 10;
export const MIN_THRESHOLD = 2;
const MIN_SECRET_BYTES = 16;
const MAX_SECRET_BYTES = 64;

export class ShareError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ShareError';
  }
}

/** Splits `secret` into `count` shares, any `threshold` of which rebuild it. */
export async function splitSecret(
  secret: Uint8Array,
  count: number,
  threshold: number,
): Promise<Uint8Array[]> {
  if (secret.length < MIN_SECRET_BYTES || secret.length > MAX_SECRET_BYTES) {
    throw new ShareError(`a secret to split is ${MIN_SECRET_BYTES} to ${MAX_SECRET_BYTES} bytes`);
  }
  if (!Number.isInteger(count) || count < MIN_SHARES || count > MAX_SHARES) {
    throw new ShareError(`a secret is split into ${MIN_SHARES} to ${MAX_SHARES} shares`);
  }
  if (!Number.isInteger(threshold) || threshold < MIN_THRESHOLD || threshold > count) {
    throw new ShareError(`the threshold is at least ${MIN_THRESHOLD} and at most the number of shares`);
  }
  return split(secret, count, threshold);
}

/**
 * Rebuilds a secret from shares. Throws on fewer than two, on shares of different lengths and on
 * two shares with the same index. Shares below the threshold, or from different splits, rebuild
 * wrong bytes, which the caller's AEAD refuses.
 */
export async function combineShares(shares: readonly Uint8Array[]): Promise<Uint8Array> {
  if (shares.length < MIN_SHARES || shares.length > MAX_SHARES) {
    throw new ShareError(`a secret is rebuilt from ${MIN_SHARES} to ${MAX_SHARES} shares`);
  }
  const length = shares[0]!.length;
  if (length < MIN_SECRET_BYTES + 1 || length > MAX_SECRET_BYTES + 1) {
    throw new ShareError('a share has the wrong length');
  }
  const indices = new Set<number>();
  for (const share of shares) {
    if (share.length !== length) throw new ShareError('the shares have different lengths');
    const index = share[length - 1]!;
    if (index === 0 || indices.has(index)) throw new ShareError('two shares have the same index');
    indices.add(index);
  }
  return combine([...shares]);
}
