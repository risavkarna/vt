import { describe, expect, it } from 'vitest';

import { fromBase64, toBase64 } from './base64';

describe('toBase64', () => {
  it('matches Node for random buffers of every padding length', () => {
    for (let length = 0; length < 40; length += 1) {
      const bytes = new Uint8Array(length).map((_, index) => (index * 37 + length) % 256);
      expect(toBase64(bytes)).toBe(Buffer.from(bytes).toString('base64'));
    }
  });
});

describe('fromBase64', () => {
  it('round-trips every length up to a block boundary and beyond', () => {
    for (let length = 0; length < 40; length += 1) {
      const bytes = Uint8Array.from({ length }, (_, index) => (index * 37 + 11) % 256);
      expect(fromBase64(toBase64(bytes))).toEqual(bytes);
    }
  });

  it('accepts input with and without padding', () => {
    expect(fromBase64('QQ==')).toEqual(Uint8Array.from([65]));
    expect(fromBase64('QQ')).toEqual(Uint8Array.from([65]));
  });

  it('throws rather than decoding nonsense — a wrong salt is a verifier that never matches', () => {
    expect(() => fromBase64('not base64!')).toThrow(TypeError);
  });
});
