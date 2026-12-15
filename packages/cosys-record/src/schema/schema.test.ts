import { describe, expect, it } from 'vitest';

import { isoDate, isoTimestamp, ulidRef } from './common';
import { tombstonePayloadSchema } from './tombstone';

describe('the primitives every payload is built from', () => {
  it('takes a timestamp only with its offset, because the offset is the time the patient lived', () => {
    expect(isoTimestamp.safeParse('2026-09-15T08:30:00+05:45').success).toBe(true);
    expect(isoTimestamp.safeParse('2026-09-15T08:30:00.000+05:45').success).toBe(true);
    expect(isoTimestamp.safeParse('2026-09-15T08:30:00').success).toBe(false);
  });

  it('takes a calendar day and nothing longer', () => {
    expect(isoDate.safeParse('2026-09-15').success).toBe(true);
    expect(isoDate.safeParse('2026-09-15T08:30:00+05:45').success).toBe(false);
    expect(isoDate.safeParse('2026-02-30').success).toBe(false);
  });

  it('takes a row reference of a ULID’s length', () => {
    expect(ulidRef.safeParse('01K5RJ4Z9P8Q7M6N5T4V3W2X1Y').success).toBe(true);
    expect(ulidRef.safeParse('01K5RJ4Z9P8Q7M6N5T4V3W2X1').success).toBe(false);
  });
});

describe('the tombstone, the one way a row is hidden', () => {
  const target = '01K5RJ4Z9P8Q7M6N5T4V3W2X1Y';

  it('names the row it hides and that row’s kind, and nothing else is required', () => {
    expect(tombstonePayloadSchema.parse({ targetId: target, targetKind: 'glucose' })).toEqual({
      targetId: target,
      targetKind: 'glucose',
    });
  });

  it('keeps when the hidden row happened, so a scoped share can place the retraction', () => {
    const payload = {
      targetId: target,
      targetKind: 'note',
      targetOccurredAt: '2026-09-15T08:30:00+05:45',
    };
    expect(tombstonePayloadSchema.parse(payload)).toEqual(payload);
  });

  it('is strict, so a field it does not know is refused rather than carried', () => {
    expect(
      tombstonePayloadSchema.safeParse({ targetId: target, targetKind: 'glucose', reason: 'x' })
        .success,
    ).toBe(false);
  });
});
