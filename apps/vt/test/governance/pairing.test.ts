/**
 * A dashboard pairing's life on the peer that made it (`src/governance/pairing.ts`): it waits
 * until its code runs out, then drops off the list after a grace; a revocation moves it to
 * `removal-pending` once, and a later revocation changes nothing. `revoked` finds a revocation by
 * its user and nonce only.
 */

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test } from 'vitest';

import {
  PAIRING_LIFETIME_MS,
  PairedBrowsers,
  UNUSED_GRACE_MS,
  canonical,
  newNonce,
  revocationRecord,
  revoked,
  stateOf,
  type PairedBrowser,
} from '../../src/governance/pairing';

const T0 = Date.UTC(2026, 11, 12, 9, 0, 0);
const entry = (nonce: string): PairedBrowser => ({
  nonce,
  userId: 'u1',
  networkHash: 'h1',
  inviteKey: 'k1',
  mintedAt: T0,
  expiresAt: canonical(T0 + PAIRING_LIFETIME_MS),
  label: null,
});

test('a pairing waits, then drops off once unused past its grace', () => {
  const e = entry('PairingNonce0001');
  expect(canonical(T0)).toBe('2026-12-12T09:00:00');
  expect(stateOf(e, T0)).toBe('waiting');
  expect(stateOf(e, T0 + PAIRING_LIFETIME_MS + UNUSED_GRACE_MS)).toBe('waiting');
  expect(stateOf(e, T0 + PAIRING_LIFETIME_MS + UNUSED_GRACE_MS + 1000)).toBeNull();
});

test('a revocation is pending once and stays so', () => {
  const log = new PairedBrowsers(mkdtempSync(join(tmpdir(), 'vt-pair-')));
  log.record(entry('PairingNonce0001'));
  log.record(entry('PairingNonce0002'));
  log.markRevoked('PairingNonce0001', T0 + 1);
  log.markRevoked('PairingNonce0001', T0 + 2);
  log.markRevoked('NoSuchPairing000', T0 + 3);
  const [a, b] = log.list();
  expect(a).toMatchObject({ nonce: 'PairingNonce0001', removal: 'pending', revokedAt: T0 + 1 });
  expect(b?.removal).toBeUndefined();
  expect(stateOf(a!, T0)).toBe('removal-pending');
  expect(stateOf(a!, T0 + PAIRING_LIFETIME_MS + UNUSED_GRACE_MS + 1000)).toBe('removed');
});

test('a revocation is found by its user and nonce', () => {
  const r = revocationRecord('u1', 'PairingNonce0001', 'n1', T0);
  expect(revoked([r], 'u1', 'PairingNonce0001')).toBe(true);
  expect(revoked([r], 'u2', 'PairingNonce0001')).toBe(false);
  expect(revoked([r], 'u1', 'PairingNonce0002')).toBe(false);
});

test('a fresh nonce never starts with a dash, so a command line never reads it as a flag', () => {
  // 0xf8 is the byte whose first six bits are base64url's dash; the first two draws start with it.
  const first = [0xf8, 0xfb, 0x00];
  let draws = 0;
  const nonce = newNonce((n) => new Uint8Array(n).fill(first[draws++] ?? 0));
  expect(draws).toBe(3);
  expect(nonce).toBe('A'.repeat(22));
});
