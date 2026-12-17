import { secp256k1 } from '@noble/curves/secp256k1.js';
import { describe, expect, it } from 'vitest';

import {
  combineShares,
  dealtShareValid,
  dkgRound1,
  dkgRound2,
  dkgRound3,
  openWith,
  sealTo,
  shareMatches,
  transportKeyPair,
  transportPublicKey,
  type DkgResult,
  type SharedX,
} from './threshold';

function runDkg(names: readonly string[], k: number): DkgResult[] {
  const r1 = names.map((n) => dkgRound1(n, k, names.length));
  const commitments = r1.map((r) => r.commitment);
  const owed = r1.map((r, i) =>
    dkgRound2(
      r.state,
      commitments.filter((_, j) => j !== i),
    ),
  );
  return r1.map((r, i) => {
    const me = r.commitment.identifier;
    const received = Object.fromEntries(
      owed.flatMap((o, j) => (j === i ? [] : [[commitments[j]!.identifier, o[me]!]])),
    );
    return dkgRound3(
      r.state,
      commitments.filter((_, j) => j !== i),
      received,
    );
  });
}

describe('threshold keys', () => {
  const names = ['kh-a', 'kh-b', 'kh-c'];
  const results = runDkg(names, 2);
  const first = results[0]!;

  it('every keyholder ends with the same group key', () => {
    expect(new Set(results.map((r) => r.groupKey)).size).toBe(1);
  });

  it('any k shares rebuild the group secret; fewer give nothing', () => {
    const shares = results.map((r) => r.share);
    for (const pair of [
      [0, 1],
      [0, 2],
      [1, 2],
    ]) {
      const got = combineShares(
        pair.map((i) => shares[i]!),
        2,
        3,
        first.groupKey,
        first.verifyingShares,
      );
      expect(got).not.toBeNull();
    }
    expect(combineShares([shares[0]!], 2, 3, first.groupKey, first.verifyingShares)).toBeNull();
    expect(
      combineShares([shares[0]!, shares[0]!], 2, 3, first.groupKey, first.verifyingShares),
    ).toBeNull();
  });

  it('a forged share is left out, and k good shares still rebuild', () => {
    const forged = { ...results[1]!.share, signingShare: results[2]!.share.signingShare };
    expect(shareMatches(forged, first.verifyingShares)).toBe(false);
    const got = combineShares(
      [forged, results[0]!.share, results[2]!.share],
      2,
      3,
      first.groupKey,
      first.verifyingShares,
    );
    expect(got).not.toBeNull();
  });

  it('a vote sealed to the group key opens with the rebuilt secret and nothing else', () => {
    const box = sealTo(first.groupKey, new TextEncoder().encode('asha'), 'cosys-vt/ballot/1');
    const secret = combineShares(
      results.slice(0, 2).map((r) => r.share),
      2,
      3,
      first.groupKey,
      first.verifyingShares,
    );
    expect(new TextDecoder().decode(openWith(secret!, box, 'cosys-vt/ballot/1')!)).toBe('asha');
    expect(openWith(secret!, box, 'cosys-vt/share/1')).toBeNull();
    expect(openWith(transportKeyPair().secret, box, 'cosys-vt/ballot/1')).toBeNull();
  });

  it('opens the same with the ECDH step given, and falls back to noble when it declines', () => {
    const k = transportKeyPair();
    const box = sealTo(k.publicKey, new TextEncoder().encode('bimal'), 'cosys-vt/ballot/1');
    const nobleX: SharedX = (sk, epk) => secp256k1.getSharedSecret(sk, epk, true).slice(1);
    const opened = (f?: SharedX) => openWith(k.secret, box, 'cosys-vt/ballot/1', f);
    expect(new TextDecoder().decode(opened(nobleX)!)).toBe('bimal');
    expect(new TextDecoder().decode(opened(() => null)!)).toBe('bimal');
    // A wrong x gives the wrong key, and the box does not open.
    expect(opened(() => new Uint8Array(32))).toBeNull();
    // Another secret with the step given opens nothing either.
    const other = transportKeyPair().secret;
    expect(openWith(other, box, 'cosys-vt/ballot/1', nobleX)).toBeNull();
  });

  it('refuses a threshold below 2 or above n', () => {
    expect(() => dkgRound1('x', 1, 3)).toThrow(/threshold/);
    expect(() => dkgRound1('x', 4, 3)).toThrow(/threshold/);
  });

  it('a dealt share passes the public check, and any other value fails it', () => {
    const ks = ['kh-a', 'kh-b', 'kh-c'];
    const r1 = ks.map((n) => dkgRound1(n, 2, 3));
    const owed = dkgRound2(
      r1[0]!.state,
      r1.slice(1).map((r) => r.commitment),
    );
    const toB = owed[r1[1]!.commitment.identifier]!;
    expect(dealtShareValid(r1[0]!.commitment, 'kh-b', toB)).toBe(true);
    expect(dealtShareValid(r1[0]!.commitment, 'kh-c', toB)).toBe(false);
    expect(dealtShareValid(r1[1]!.commitment, 'kh-b', toB)).toBe(false);
    const off = (BigInt(`0x${toB}`) + 1n).toString(16).padStart(64, '0');
    expect(dealtShareValid(r1[0]!.commitment, 'kh-b', off)).toBe(false);
    expect(dealtShareValid(r1[0]!.commitment, 'kh-b', 'zz')).toBe(false);
  });

  it('a transport secret gives back its public key', () => {
    const t = transportKeyPair();
    expect(transportPublicKey(t.secret)).toBe(t.publicKey);
  });
});
