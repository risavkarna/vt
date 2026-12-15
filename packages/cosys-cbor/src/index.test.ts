import { describe, expect, it } from 'vitest';

import { CBOR } from './index';

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');

describe('@cosys/cbor, the inlined CBOR.js', () => {
  it('writes the bytes the spec writes for the same item', () => {
    // spec/Macer/Cbor.lean: toBytes (.map [(0, .text "a"), (1, .array [.uint 1, .nint 0])])
    const map = CBOR.Map()
      .set(CBOR.Int(1), CBOR.Array().add(CBOR.Int(1)).add(CBOR.Int(-1)))
      .set(CBOR.Int(0), CBOR.String('a'));
    expect(hex(map.encode())).toBe('a200616101820120');
  });

  it('writes integers in their shortest form, at the edges of each width', () => {
    expect(hex(CBOR.Int(23).encode())).toBe('17');
    expect(hex(CBOR.Int(24).encode())).toBe('1818');
    expect(hex(CBOR.Int(1_000_000_000_000n).encode())).toBe('1b000000e8d4a51000');
    expect(hex(CBOR.Int(-9_223_372_036_854_775_808n).encode())).toBe('3b7fffffffffffffff');
  });

  it('refuses a map whose keys are out of order, and an integer not in its shortest form', () => {
    expect(() => CBOR.decode(Uint8Array.from([0xa2, 0x01, 0x00, 0x00, 0x00]))).toThrow();
    expect(() => CBOR.decode(Uint8Array.from([0x18, 0x04]))).toThrow();
  });
});
