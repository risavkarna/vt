import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { sign, signingPublicKey, verifySignature } from '@cosys/crypto';
import { decode, encode, TombstoneCodec } from '@cosys/macer';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { tombstonePayloadSchema } from './schema/tombstone';
import { signedRowMessage } from './signed';
import { instantOf, TOMBSTONE_V2 } from './tombstone-lens';
import { currentVersion, type Payload } from './versions';

/** The lens for `tombstone` (ADR-37 §12; PLAN M56-8). */

/** A property runs thousands of cases; a busy laptop needs room. */
const PROPERTY_TIMEOUT = 60_000;

const ulid = fc.string({ minLength: 26, maxLength: 26 });
const kind = fc.string({ minLength: 1, maxLength: 40 });
const pad = (n: number, w: number) => String(n).padStart(w, '0');

/** ISO 8601 times with an offset in the forms `z.iso.datetime({ offset: true })` accepts. */
const iso = fc
  .record({
    at: fc.date({
      min: new Date('1970-01-01T00:00:00Z'),
      max: new Date('2099-12-31T23:59:59Z'),
      noInvalidDate: true,
    }),
    offset: fc.integer({ min: -720, max: 840 }),
    zulu: fc.boolean(),
    fraction: fc.constantFrom('', '.0', '.5', '.123', '.120', '.123456', '.000'),
    seconds: fc.boolean(),
  })
  .map(({ at, offset, zulu, fraction, seconds }) => {
    const minutes = zulu ? 0 : offset;
    const local = new Date(at.getTime() + minutes * 60_000);
    const sec = seconds || fraction !== '' ? `:${pad(local.getUTCSeconds(), 2)}${fraction}` : '';
    const abs = Math.abs(minutes);
    const zone = zulu
      ? 'Z'
      : `${minutes < 0 ? '-' : '+'}${pad(Math.floor(abs / 60), 2)}:${pad(abs % 60, 2)}`;
    return (
      `${pad(local.getUTCFullYear(), 4)}-${pad(local.getUTCMonth() + 1, 2)}-${pad(local.getUTCDate(), 2)}` +
      `T${pad(local.getUTCHours(), 2)}:${pad(local.getUTCMinutes(), 2)}${sec}${zone}`
    );
  });

/** Every version 1 payload the schema accepts, with and without the hidden row's time. */
const v1 = fc
  .record({
    targetId: ulid,
    targetKind: kind,
    targetOccurredAt: fc.option(iso, { nil: undefined }),
  })
  .map(({ targetOccurredAt, ...rest }) =>
    targetOccurredAt === undefined ? rest : { ...rest, targetOccurredAt },
  )
  .filter((p) => tombstonePayloadSchema.safeParse(p).success);

const strip = ({ v: _v, ...rest }: Payload) => rest;

describe('the lens for tombstone', () => {
  it('reads a time as UTC milliseconds and its offset, keeping the text only where rendering would change it', () => {
    expect(instantOf('2026-09-15T08:30:00+05:45')).toEqual({
      utcMs: '1789440300000',
      offsetMin: '345',
    });
    expect(instantOf('2026-09-15T02:45:00.120+00:00')).toEqual({
      utcMs: '1789440300120',
      offsetMin: '0',
    });
    expect(instantOf('2026-09-15T02:45:00Z')).toEqual({
      utcMs: '1789440300000',
      offsetMin: '0',
      text: '2026-09-15T02:45:00Z',
    });
    expect(instantOf('2026-09-15T02:45:00.123456+00:00').text).toBe(
      '2026-09-15T02:45:00.123456+00:00',
    );
  });

  it(
    'brings every version 1 tombstone back unchanged: downgrade after upgrade is the identity',
    () => {
      fc.assert(
        fc.property(v1, (p) => {
          expect(TOMBSTONE_V2.downgrade(TOMBSTONE_V2.upgrade(p))).toEqual(p);
        }),
        { numRuns: 2000 },
      );
    },
    PROPERTY_TIMEOUT,
  );

  it(
    'lifts every version 1 tombstone to a MACER tombstone, which @cosys/macer encodes and reads back',
    () => {
      fc.assert(
        fc.property(v1, (p) => {
          const up = TOMBSTONE_V2.upgrade(p);
          expect(up.v).toBe(2);
          const value = TombstoneCodec.fromJson(strip(up));
          expect(
            TombstoneCodec.toJson(decode(TombstoneCodec, encode(TombstoneCodec, value))),
          ).toEqual(strip(up));
        }),
        { numRuns: 500 },
      );
    },
    PROPERTY_TIMEOUT,
  );

  it(
    'keeps a row signed over canonical JSON verifying with its original bytes after a round trip',
    () => {
      const secret = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
      const key = signingPublicKey(secret);
      fc.assert(
        fc.property(v1, ulid, (p, id) => {
          const header = {
            id,
            kind: 'tombstone',
            deviceId: 'device-a',
            occurredAt: '2026-11-25T10:00:00+05:45',
          };
          const signature = sign(signedRowMessage('tapp-row/v1', header, [p]), secret);
          const back = TOMBSTONE_V2.downgrade(TOMBSTONE_V2.upgrade(p));
          expect(
            verifySignature(signature, signedRowMessage('tapp-row/v1', header, [back]), key),
          ).toBe(true);
        }),
        { numRuns: 300 },
      );
    },
    PROPERTY_TIMEOUT,
  );

  it('is not registered, so no build says it reads tombstones at version 2 before the wire opens', () => {
    expect(currentVersion('tombstone')).toBe(1);
  });

  it('has no version 1 for a tombstone of a row named by its content hash', () => {
    const newer = {
      v: 2,
      target: {
        role: 'retracts',
        target: { $: 'entry', id: { $: 'content', hash: 'a1'.repeat(32) } },
      },
      targetKind: 'glucose',
    };
    expect(() => TOMBSTONE_V2.downgrade(newer)).toThrow(/content hash/);
  });
});

/**
 * The lens vectors Lean computes (`spec/scripts/lens-vectors.lean`, `Macer.Lenses.Tombstone`; PLAN
 * M62-10, M64-2): TypeScript's pair gives the same version 2 for each version 1 vector, and the same
 * version 1 back.
 */
describe('tombstone lens vectors from the spec', () => {
  const vectors = JSON.parse(
    readFileSync(
      join(import.meta.dirname, '..', '..', '..', 'spec', 'out', 'lenses', 'tombstone.json'),
      'utf8',
    ),
  ) as { v1: Record<string, unknown>; v2: Record<string, unknown> }[];

  it('reproduces every vector both ways', () => {
    expect(vectors.length).toBeGreaterThan(5);
    for (const { v1, v2 } of vectors) {
      expect(TOMBSTONE_V2.upgrade(v1)).toEqual(v2);
      expect(TOMBSTONE_V2.downgrade(v2)).toEqual(v1);
    }
  });
});
