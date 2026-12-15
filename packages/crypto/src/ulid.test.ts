import { describe, expect, it } from 'vitest';

import { ULID_LENGTH, isUlid, resetUlidMonotonicity, ulid, ulidTime } from './ulid';

describe('ulid', () => {
  it('is 26 characters of Crockford base32', () => {
    const id = ulid();
    expect(id).toHaveLength(ULID_LENGTH);
    expect(id).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(isUlid(id)).toBe(true);
  });

  it('encodes the timestamp it was given', () => {
    const now = Date.parse('2026-09-15T08:30:00.000Z');
    expect(ulidTime(ulid(now))).toBe(now);
  });

  it('sorts lexicographically by creation time', () => {
    const earlier = ulid(Date.parse('2026-01-01T00:00:00.000Z'));
    const later = ulid(Date.parse('2026-06-01T00:00:00.000Z'));
    expect(earlier < later).toBe(true);
  });

  it('does not collide across many ids at the same millisecond', () => {
    const now = Date.now();
    const ids = new Set(Array.from({ length: 5000 }, () => ulid(now)));
    expect(ids.size).toBe(5000);
  });

  it('rejects strings that are not ULIDs', () => {
    expect(isUlid('')).toBe(false);
    expect(isUlid('nope')).toBe(false);
    // I, L, O and U are excluded from the alphabet.
    expect(isUlid('01JIIIIIIIIIIIIIIIIIIIIIII')).toBe(false);
    expect(() => ulidTime('nope')).toThrow(TypeError);
  });

  it('refuses timestamps outside the 48-bit range', () => {
    expect(() => ulid(-1)).toThrow(RangeError);
    expect(() => ulid(2 ** 49)).toThrow(RangeError);
  });
});

describe('monotonicity within a millisecond', () => {
  it('issues ids that sort in the order they were issued', () => {
    // Every list in the app breaks a timestamp tie with the id. Without this, the three
    // pages of a scanned lab report come back shuffled.
    const now = Date.now();
    const ids = Array.from({ length: 1000 }, () => ulid(now));
    expect([...ids].sort()).toEqual(ids);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('still encodes the timestamp it was given, even one in the past', () => {
    ulid(1_789_500_000_000);
    const earlier = ulid(1_700_000_000_000);
    expect(ulidTime(earlier)).toBe(1_700_000_000_000);
  });

  it('starts from fresh entropy on a new millisecond', () => {
    const first = ulid(1_789_500_000_000);
    const second = ulid(1_789_500_000_001);
    expect(second.slice(10)).not.toBe(first.slice(10));
  });

  it('can be reset, which is the only thing tests need from it', () => {
    resetUlidMonotonicity();
    expect(isUlid(ulid(1_789_500_000_000))).toBe(true);
  });
});
