import { describe, expect, it } from 'vitest';

import { assertionSchema, assertPayloadSchema, assertRowMessage } from './schema/assert';
import { canonicalJson, signedRowMessage } from './signed';

const header = {
  id: '01J0000000000000000000000B',
  kind: 'assert',
  deviceId: 'd',
  occurredAt: '2026-10-21T10:00:00+05:45',
};
const subject = { role: 'subject', to: 'b'.repeat(64), kind: 'key' as const };
const assertion = {
  claim: 'paired_with' as const,
  refs: [subject],
  validFrom: '2026-10-21T10:00:00+05:45',
};

describe('the bytes a signed row covers', () => {
  it('are canonical JSON: keys sorted, undefined members dropped, arrays kept in order', () => {
    expect(canonicalJson({ b: 1, a: [{ d: undefined, c: 'x' }, 2] })).toBe(
      '{"a":[{"c":"x"},2],"b":1}',
    );
  });

  it('are the context, a newline, and the header with the parts, whatever order a writer used', () => {
    const message = new TextDecoder().decode(signedRowMessage('ctx/v1', header, [{ z: 1, a: 2 }]));
    expect(message).toBe(
      'ctx/v1\n["01J0000000000000000000000B","assert","d","2026-10-21T10:00:00+05:45",{"a":2,"z":1}]',
    );
  });

  it('bind an assertion to its row, its signer and its claim', () => {
    const one = assertRowMessage(header, { assertion, signer: 'a'.repeat(64) });
    expect(new TextDecoder().decode(one).startsWith('tapp-assert/row/v1\n')).toBe(true);
    expect(
      assertRowMessage(
        { ...header, id: '01J0000000000000000000000C' },
        { assertion, signer: 'a'.repeat(64) },
      ),
    ).not.toEqual(one);
    expect(assertRowMessage(header, { assertion, signer: 'c'.repeat(64) })).not.toEqual(one);
  });
});

describe('an assertion’s shape', () => {
  it('needs a subject, a claim from the list, and an end after its start', () => {
    expect(assertionSchema.safeParse(assertion).success).toBe(true);
    expect(
      assertionSchema.safeParse({ ...assertion, refs: [{ ...subject, role: 'signer' }] }).success,
    ).toBe(false);
    expect(assertionSchema.safeParse({ ...assertion, claim: 'trusted' }).success).toBe(false);
    expect(
      assertionSchema.safeParse({ ...assertion, validUntil: '2026-10-21T09:00:00+05:45' }).success,
    ).toBe(false);
  });

  it('has nowhere to put a number', () => {
    expect(assertionSchema.safeParse({ ...assertion, score: 1 }).success).toBe(false);
    expect(
      assertionSchema.safeParse({ ...assertion, refs: [{ ...subject, weight: 0.5 }] }).success,
    ).toBe(false);
    expect(
      assertPayloadSchema.safeParse({
        assertion,
        signer: 'a'.repeat(64),
        signature: 'c'.repeat(128),
        rank: 1,
      }).success,
    ).toBe(false);
  });
});
