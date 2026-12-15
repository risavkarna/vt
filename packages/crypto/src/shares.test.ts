import { describe, expect, it } from 'vitest';

import { randomBytes } from './entropy';
import { ShareError, combineShares, splitSecret } from './shares';

const equal = (a: Uint8Array, b: Uint8Array) =>
  a.length === b.length && a.every((byte, index) => byte === b[index]);

/** Every subset of `items` of size `k`. */
function subsets<T>(items: readonly T[], k: number): T[][] {
  if (k === 0) return [[]];
  if (items.length < k) return [];
  const [first, ...rest] = items;
  return [...subsets(rest, k - 1).map((tail) => [first!, ...tail]), ...subsets(rest, k)];
}

describe('splitSecret and combineShares (ADR-03 S11a)', () => {
  it('any threshold of the shares rebuilds the secret, in any order', async () => {
    const secret = randomBytes(32);
    const shares = await splitSecret(secret, 5, 3);
    expect(shares).toHaveLength(5);
    for (const chosen of subsets(shares, 3)) {
      expect(equal(await combineShares(chosen), secret)).toBe(true);
      expect(equal(await combineShares([...chosen].reverse()), secret)).toBe(true);
    }
    for (const chosen of subsets(shares, 4)) {
      expect(equal(await combineShares(chosen), secret)).toBe(true);
    }
  });

  it('fewer than the threshold rebuild something other than the secret', async () => {
    const secret = randomBytes(32);
    const shares = await splitSecret(secret, 5, 3);
    for (const chosen of subsets(shares, 2)) {
      expect(equal(await combineShares(chosen), secret)).toBe(false);
    }
  });

  it('shares from two different splits of the same secret do not rebuild it', async () => {
    const secret = randomBytes(32);
    const first = await splitSecret(secret, 3, 2);
    const second = await splitSecret(secret, 3, 2);
    const mixed = [first[0]!, second.find((share) => share[32] !== first[0]![32])!];
    expect(equal(await combineShares(mixed), secret)).toBe(false);
  });

  it('a share is the secret length plus one index byte, and the indices differ', async () => {
    const shares = await splitSecret(randomBytes(32), 10, 2);
    expect(shares.every((share) => share.length === 33)).toBe(true);
    expect(new Set(shares.map((share) => share[32])).size).toBe(10);
    expect(shares.every((share) => share[32] !== 0)).toBe(true);
  });

  it('refuses a threshold of one, which would make each share the whole secret', async () => {
    await expect(splitSecret(randomBytes(32), 3, 1)).rejects.toBeInstanceOf(ShareError);
  });

  it('refuses a threshold above the count, and counts outside two to ten', async () => {
    await expect(splitSecret(randomBytes(32), 3, 4)).rejects.toBeInstanceOf(ShareError);
    await expect(splitSecret(randomBytes(32), 1, 2)).rejects.toBeInstanceOf(ShareError);
    await expect(splitSecret(randomBytes(32), 11, 2)).rejects.toBeInstanceOf(ShareError);
    await expect(splitSecret(randomBytes(32), 3.5, 2)).rejects.toBeInstanceOf(ShareError);
  });

  it('refuses a secret shorter than sixteen or longer than sixty-four bytes', async () => {
    await expect(splitSecret(randomBytes(8), 3, 2)).rejects.toBeInstanceOf(ShareError);
    await expect(splitSecret(randomBytes(65), 3, 2)).rejects.toBeInstanceOf(ShareError);
  });

  it('refuses one share, shares of two lengths and the same share twice', async () => {
    const shares = await splitSecret(randomBytes(32), 3, 2);
    await expect(combineShares([shares[0]!])).rejects.toBeInstanceOf(ShareError);
    await expect(combineShares([shares[0]!, shares[1]!.subarray(1)])).rejects.toBeInstanceOf(
      ShareError,
    );
    await expect(combineShares([shares[0]!, shares[0]!])).rejects.toBeInstanceOf(ShareError);
  });
});
