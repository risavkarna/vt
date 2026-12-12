/**
 * The registration code (`election/reassociation.ts`): upstream's encoding, and a code that the
 * identity key alone reproduces and that names one registrant.
 */
import { randomBytes } from '@cosys/crypto';
import { expect, test } from 'vitest';

import {
  REGISTRATION_CODE_ALPHABET,
  REGISTRATION_CODE_LENGTH,
  encodeCode,
  registrationCode,
} from '../../src/election/reassociation';

test('the code is upstream encoding: ten characters, five bits each, from the first bytes', () => {
  expect(encodeCode(new Uint8Array(32))).toBe('0000000000');
  expect(encodeCode(new Uint8Array(32).fill(0xff))).toBe('ZZZZZZZZZZ');
  // the values 1 to 10, five bits each
  expect(encodeCode(new Uint8Array([0x08, 0x86, 0x42, 0x98, 0xe8, 0x4a, 0x80]))).toBe('123456789A');
});

test('the same key and registrant give the same code; another registrant or key does not', () => {
  const secret = randomBytes(32);
  const id = '5f0c8a52-3d1e-4b6a-9c2d-7e8f9a0b1c2d';
  const code = registrationCode(id, secret);
  expect(code).toHaveLength(REGISTRATION_CODE_LENGTH);
  expect([...code].every((c) => REGISTRATION_CODE_ALPHABET.includes(c))).toBe(true);
  expect(registrationCode(id, secret)).toBe(code);
  expect(registrationCode('0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d', secret)).not.toBe(code);
  expect(registrationCode(id, randomBytes(32))).not.toBe(code);
});
