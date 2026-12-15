import { describe, expect, it } from 'vitest';

import { concatBytes, readUint32, utf8 } from './bytes';
import { DecryptionError } from './cipher';
import { randomBytes, randomKey } from './random';
import {
  chunkNonce,
  opensStream,
  openStream,
  sealStream,
  StreamFormatError,
  STREAM_CHUNK_BYTES,
  STREAM_NONCE_BASE_BYTES,
} from './stream';

const key = randomKey();
const base = randomBytes(STREAM_NONCE_BASE_BYTES);

async function* once(bytes: Uint8Array): AsyncIterable<Uint8Array> {
  yield bytes;
}

async function* fromChunks(chunks: readonly Uint8Array[]): AsyncIterable<Uint8Array> {
  for (const chunk of chunks) yield chunk;
}

async function drain(source: AsyncIterable<Uint8Array>): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of source) chunks.push(chunk);
  return concatBytes(chunks);
}

async function frames(source: AsyncIterable<Uint8Array>): Promise<Uint8Array[]> {
  const sealed = await drain(source);
  const out: Uint8Array[] = [];
  let offset = 0;
  while (offset < sealed.length) {
    const length = readUint32(sealed, offset);
    out.push(sealed.subarray(offset, offset + 4 + length));
    offset += 4 + length;
  }
  return out;
}

/** Deterministic filler, so a failure names a byte rather than a seed. */
function pattern(length: number): Uint8Array {
  const out = new Uint8Array(length);
  for (let index = 0; index < length; index += 1) out[index] = (index * 7 + 13) % 256;
  return out;
}

describe('chunkNonce', () => {
  it('is the base, the counter and the final flag', () => {
    const nonce = chunkNonce(base, 0, false);
    expect(nonce).toHaveLength(24);
    expect([...nonce.subarray(0, STREAM_NONCE_BASE_BYTES)]).toEqual([...base]);
    expect([...nonce.subarray(STREAM_NONCE_BASE_BYTES)]).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
  });

  it('counts big-endian across the seven counter bytes', () => {
    expect([...chunkNonce(base, 1, false).subarray(STREAM_NONCE_BASE_BYTES)]).toEqual([
      0, 0, 0, 0, 0, 0, 1, 0,
    ]);
    expect([...chunkNonce(base, 256, false).subarray(STREAM_NONCE_BASE_BYTES)]).toEqual([
      0, 0, 0, 0, 0, 1, 0, 0,
    ]);
  });

  it('sets the last byte for the final chunk, and only then', () => {
    expect(chunkNonce(base, 3, true)[23]).toBe(1);
    expect(chunkNonce(base, 3, false)[23]).toBe(0);
  });

  /**
   * The property that actually matters. A nonce repeated across two chunks under one key
   * would leak the plaintext of both, and no round-trip test would ever notice.
   */
  it('never repeats across indices or across the flag', () => {
    const seen = new Set<string>();
    for (let index = 0; index < 400; index += 1) {
      for (const final of [false, true]) {
        seen.add(chunkNonce(base, index, final).join(','));
      }
    }
    expect(seen.size).toBe(800);
  });

  it('refuses a base of the wrong width or an index it cannot address', () => {
    expect(() => chunkNonce(new Uint8Array(8), 0, false)).toThrow(TypeError);
    expect(() => chunkNonce(base, -1, false)).toThrow(RangeError);
  });
});

describe('sealStream and openStream', () => {
  it.each([
    ['empty', 0],
    ['a byte', 1],
    ['under one chunk', 1000],
    ['exactly one chunk', STREAM_CHUNK_BYTES],
    ['one chunk and a byte', STREAM_CHUNK_BYTES + 1],
    ['several chunks', STREAM_CHUNK_BYTES * 3 + 77],
  ])('round-trips %s', async (_name, length) => {
    const plaintext = pattern(length);
    const sealed = await drain(sealStream(key, base, once(plaintext)));
    const opened = await drain(openStream(key, base, once(sealed)));
    expect([...opened]).toEqual([...plaintext]);
  });

  it('seals an empty stream as exactly one final frame', async () => {
    // Without it, an empty archive and a truncated one would look the same.
    expect(await frames(sealStream(key, base, fromChunks([])))).toHaveLength(1);
  });

  it('does not care how the plaintext was chunked on the way in', async () => {
    const plaintext = pattern(STREAM_CHUNK_BYTES * 2 + 5);
    const dribbled = fromChunks(
      Array.from({ length: 40 }, (_, index) =>
        plaintext.subarray(
          Math.floor((index * plaintext.length) / 40),
          Math.floor(((index + 1) * plaintext.length) / 40),
        ),
      ),
    );
    const a = await drain(sealStream(key, base, once(plaintext)));
    const b = await drain(sealStream(key, base, dribbled));
    expect([...a]).toEqual([...b]);
  });

  it('opens a stream delivered in arbitrary pieces', async () => {
    const plaintext = pattern(STREAM_CHUNK_BYTES + 200);
    const sealed = await drain(sealStream(key, base, once(plaintext)));
    const pieces = fromChunks(
      Array.from({ length: 13 }, (_, index) =>
        sealed.subarray(
          Math.floor((index * sealed.length) / 13),
          Math.floor(((index + 1) * sealed.length) / 13),
        ),
      ),
    );
    expect([...(await drain(openStream(key, base, pieces)))]).toEqual([...plaintext]);
  });

  it('authenticates the associated data, so an edited manifest will not open', async () => {
    const manifest = utf8('{"m":32768}');
    const sealed = await drain(sealStream(key, base, once(pattern(100)), manifest));
    await expect(drain(openStream(key, base, once(sealed), utf8('{"m":8}')))).rejects.toThrow(
      DecryptionError,
    );
    await expect(drain(openStream(key, base, once(sealed)))).rejects.toThrow(DecryptionError);
  });

  it('will not open under the wrong key or the wrong nonce base', async () => {
    const sealed = await drain(sealStream(key, base, once(pattern(100))));
    await expect(drain(openStream(randomKey(), base, once(sealed)))).rejects.toThrow(
      DecryptionError,
    );
    await expect(
      drain(openStream(key, randomBytes(STREAM_NONCE_BASE_BYTES), once(sealed))),
    ).rejects.toThrow(DecryptionError);
  });

  it('refuses a flipped bit', async () => {
    const sealed = await drain(sealStream(key, base, once(pattern(100))));
    sealed[sealed.length - 1]! ^= 1;
    await expect(drain(openStream(key, base, once(sealed)))).rejects.toThrow(DecryptionError);
  });

  /**
   * The three attacks the framing exists to stop. A one-shot AEAD gets these for free;
   * a chunked one only gets them if the chunking is built to.
   */
  it('refuses a truncated archive rather than restoring a plausible prefix', async () => {
    const all = await frames(sealStream(key, base, once(pattern(STREAM_CHUNK_BYTES * 3))));
    expect(all.length).toBeGreaterThan(2);
    const cut = concatBytes(all.slice(0, all.length - 1));
    await expect(drain(openStream(key, base, once(cut)))).rejects.toThrow(StreamFormatError);
  });

  it('refuses reordered chunks', async () => {
    const all = await frames(sealStream(key, base, once(pattern(STREAM_CHUNK_BYTES * 3))));
    const swapped = concatBytes([all[1]!, all[0]!, ...all.slice(2)]);
    await expect(drain(openStream(key, base, once(swapped)))).rejects.toThrow(DecryptionError);
  });

  it('refuses data appended after the last chunk', async () => {
    const sealed = await drain(sealStream(key, base, once(pattern(100))));
    const extra = await drain(sealStream(key, base, once(pattern(50))));
    await expect(drain(openStream(key, base, once(concatBytes([sealed, extra]))))).rejects.toThrow(
      StreamFormatError,
    );
  });

  it('refuses a frame length that is not a frame length', async () => {
    const sealed = await drain(sealStream(key, base, once(pattern(100))));
    sealed[0] = 0xff;
    await expect(drain(openStream(key, base, once(sealed)))).rejects.toThrow(StreamFormatError);
  });

  it('refuses an empty file', async () => {
    await expect(drain(openStream(key, base, fromChunks([])))).rejects.toThrow(StreamFormatError);
  });

  it('refuses a key of the wrong length before it touches the stream', async () => {
    await expect(drain(sealStream(new Uint8Array(16), base, once(pattern(1))))).rejects.toThrow(
      TypeError,
    );
  });
});

/**
 * F31's read half: whether a key fits, without reading the stream it would open.
 *
 * It is the AEAD's own statement and nothing more — a frame whose Poly1305 tag verifies
 * under a key was sealed under that key — which is why one frame is enough and why this
 * belongs behind the crypto seam rather than in the backup feature (ADR-03 rule 1, §D).
 */
describe('opensStream', () => {
  it('says yes to the key it was sealed with', async () => {
    const sealed = await drain(sealStream(key, base, once(pattern(STREAM_CHUNK_BYTES * 3))));
    await expect(opensStream(key, base, once(sealed))).resolves.toBe(true);
  });

  it('says no to another key, rather than throwing', async () => {
    // "No" is an answer here. A patient checking a phrase they half-remember is not an
    // error path.
    const sealed = await drain(sealStream(key, base, once(pattern(1000))));
    await expect(opensStream(randomKey(), base, once(sealed))).resolves.toBe(false);
  });

  it('says no when the associated data has been edited', async () => {
    // The manifest travels in the clear and is the AAD, so an edited KDF cost fails to open
    // rather than opening cheaply (ADR-03 §3).
    const sealed = await drain(sealStream(key, base, once(pattern(1000)), utf8('{"m":32}')));
    await expect(opensStream(key, base, once(sealed), utf8('{"m":8}'))).resolves.toBe(false);
  });

  it('says yes for an empty stream, which is one final frame', async () => {
    const sealed = await drain(sealStream(key, base, fromChunks([])));
    await expect(opensStream(key, base, once(sealed))).resolves.toBe(true);
  });

  it('reads one frame and stops', async () => {
    // ADR-03 §7, as a number: a frame is at most 64 KiB, so the answer costs 64 KiB
    // whatever the archive weighs.
    const sealed = await drain(sealStream(key, base, once(pattern(STREAM_CHUNK_BYTES * 8))));
    let read = 0;
    async function* counted(): AsyncIterable<Uint8Array> {
      for (let at = 0; at < sealed.length; at += 4096) {
        const chunk = sealed.subarray(at, at + 4096);
        read += chunk.length;
        yield chunk;
      }
    }
    await expect(opensStream(key, base, counted())).resolves.toBe(true);
    expect(read).toBeLessThan(STREAM_CHUNK_BYTES + 8192);
  });

  it('throws on something that is not a framed stream at all', async () => {
    await expect(opensStream(key, base, once(utf8('nope')))).rejects.toThrow(StreamFormatError);
  });

  it('throws rather than guessing when the stream ends inside its first frame', async () => {
    // `TruncatedStreamError` from the byte reader rather than `StreamFormatError`, because
    // the frame's length prefix was read and then not honoured. What matters is that a cut
    // file never comes back as "yes, that is your passphrase".
    const sealed = await drain(sealStream(key, base, once(pattern(20_000))));
    await expect(opensStream(key, base, once(sealed.subarray(0, 900)))).rejects.toThrow(
      /stream ended after/,
    );
  });

  it('refuses a key of the wrong length, which is a programming error and not an answer', async () => {
    const sealed = await drain(sealStream(key, base, once(pattern(10))));
    await expect(opensStream(randomBytes(8), base, once(sealed))).rejects.toThrow(TypeError);
  });
});
