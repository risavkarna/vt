import { describe, expect, it } from 'vitest';

import {
  concatBytes,
  createByteReader,
  fromUtf8,
  readUint32,
  rechunk,
  TruncatedStreamError,
  utf8,
  writeUint32,
} from './bytes';

async function* stream(...chunks: (Uint8Array | number[])[]): AsyncIterable<Uint8Array> {
  for (const chunk of chunks) yield chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
}

async function collect(source: AsyncIterable<Uint8Array>): Promise<number[][]> {
  const out: number[][] = [];
  for await (const chunk of source) out.push([...chunk]);
  return out;
}

describe('rechunk', () => {
  it('splits a large chunk into exact sizes with a shorter tail', async () => {
    expect(await collect(rechunk(stream([1, 2, 3, 4, 5]), 2))).toEqual([[1, 2], [3, 4], [5]]);
  });

  it('joins small chunks up to the size', async () => {
    expect(await collect(rechunk(stream([1], [2], [3], [4]), 3))).toEqual([[1, 2, 3], [4]]);
  });

  it('passes an exact multiple through without a trailing empty chunk', async () => {
    expect(await collect(rechunk(stream([1, 2], [3, 4]), 2))).toEqual([
      [1, 2],
      [3, 4],
    ]);
  });

  it('yields nothing for an empty stream', async () => {
    expect(await collect(rechunk(stream(), 4))).toEqual([]);
    expect(await collect(rechunk(stream([], []), 4))).toEqual([]);
  });

  it('refuses a size that is not a size', async () => {
    await expect(collect(rechunk(stream([1]), 0))).rejects.toThrow(TypeError);
  });
});

describe('createByteReader', () => {
  it('reads exactly what was asked for, across chunk boundaries', async () => {
    const reader = createByteReader(stream([1, 2], [3, 4, 5], [6]));
    expect([...(await reader.exact(3))!]).toEqual([1, 2, 3]);
    expect([...(await reader.exact(3))!]).toEqual([4, 5, 6]);
    expect(await reader.exact(1)).toBeNull();
  });

  it('returns null at a clean end of stream, so a caller can tell "done" from "short"', async () => {
    const reader = createByteReader(stream([1, 2]));
    expect([...(await reader.exact(2))!]).toEqual([1, 2]);
    expect(await reader.exact(4)).toBeNull();
  });

  /** A truncated archive is a fault. Returning the fragment would restore half a record. */
  it('throws when the stream ends part-way through a read', async () => {
    const reader = createByteReader(stream([1, 2, 3]));
    await expect(reader.exact(8)).rejects.toThrow(TruncatedStreamError);
  });

  it('reads what is there with some()', async () => {
    const reader = createByteReader(stream([1, 2, 3]));
    expect([...(await reader.some(8))!]).toEqual([1, 2, 3]);
    expect(await reader.some(1)).toBeNull();
  });

  it('reports done without consuming anything', async () => {
    const reader = createByteReader(stream([7]));
    expect(await reader.done()).toBe(false);
    expect([...(await reader.exact(1))!]).toEqual([7]);
    expect(await reader.done()).toBe(true);
  });

  it('skips empty chunks rather than treating one as the end', async () => {
    const reader = createByteReader(stream([], [1], [], [2]));
    expect([...(await reader.exact(2))!]).toEqual([1, 2]);
  });

  it('reads zero bytes without touching the stream', async () => {
    const reader = createByteReader(stream());
    expect([...(await reader.exact(0))!]).toEqual([]);
  });
});

describe('uint32 and utf8', () => {
  it.each([0, 1, 512, 65_535, 0xffff_ffff])('round-trips %i', (value) => {
    expect(readUint32(writeUint32(value))).toBe(value);
  });

  it('is big-endian, which is what the container writes', () => {
    expect([...writeUint32(0x01020304)]).toEqual([1, 2, 3, 4]);
  });

  it('refuses a value that is not a uint32', () => {
    expect(() => writeUint32(-1)).toThrow(RangeError);
    expect(() => writeUint32(2 ** 32)).toThrow(RangeError);
    expect(() => writeUint32(1.5)).toThrow(RangeError);
  });

  it('reads at an offset', () => {
    expect(readUint32(new Uint8Array([9, 9, 0, 0, 1, 0]), 2)).toBe(256);
  });

  it('round-trips text, Devanagari included', () => {
    expect(fromUtf8(utf8('सुगर 140'))).toBe('सुगर 140');
  });

  it('concatenates', () => {
    expect([...concatBytes([new Uint8Array([1]), new Uint8Array([2, 3])])]).toEqual([1, 2, 3]);
  });
});
