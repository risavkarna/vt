import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { type Codec, decode, encode } from './codec';
import { CONCEPTS, TYPES } from './generated';

/** `spec/out/vectors.json`, byte for byte, both ways (PLAN M56-5). */
interface Case {
  readonly concept: string;
  readonly version: number;
  readonly name: string;
  readonly hex: string;
  readonly value?: unknown;
}
const doc = JSON.parse(
  readFileSync(join(import.meta.dirname, '..', '..', '..', 'spec', 'out', 'vectors.json'), 'utf8'),
) as { vectors: Case[]; rejected: Case[]; refused: Case[] };

const unhex = (s: string) => Uint8Array.from(s.match(/../g) ?? [], (p) => parseInt(p, 16));
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

function codecOf(c: Case): Codec<unknown> {
  const codec = CONCEPTS[`${c.concept}@${c.version}`] ?? TYPES[c.concept];
  if (codec === undefined) throw new Error(`no codec for ${c.concept} v${c.version}`);
  return codec;
}

/** Decoded to the same JSON, the JSON encoded to the same bytes; returns the validators' verdict. */
function bothWays(c: Case): boolean {
  const codec = codecOf(c);
  const value = decode(codec, unhex(c.hex));
  expect(codec.toJson(value), `${c.concept}: ${c.name}`).toEqual(c.value);
  expect(hex(encode(codec, codec.fromJson(c.value))), `${c.concept}: ${c.name}`).toBe(c.hex);
  return codec.valid(value);
}

describe('spec/out/vectors.json in TypeScript', () => {
  it.each(doc.vectors.map((c) => [`${c.concept}: ${c.name}`, c] as const))(
    'reads and writes %s, and its validators accept it',
    (_, c) => expect(bothWays(c)).toBe(true),
  );

  it.each(doc.rejected.map((c) => [`${c.concept}: ${c.name}`, c] as const))(
    'reads and writes %s, and a validator refuses it',
    (_, c) => expect(bothWays(c)).toBe(false),
  );

  it.each(doc.refused.map((c) => [`${c.concept}: ${c.name}`, c] as const))(
    'refuses to decode %s',
    (_, c) => expect(() => decode(codecOf(c), unhex(c.hex))).toThrow(),
  );
});
