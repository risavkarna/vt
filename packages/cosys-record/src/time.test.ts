import { describe, expect, it } from 'vitest';

import { isoWithOffset, localDay } from './time';

describe('isoWithOffset', () => {
  it('keeps the device offset rather than normalising to UTC', () => {
    const value = isoWithOffset(new Date('2026-09-15T08:30:00.000Z'));
    expect(value).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}[+-]\d{2}:\d{2}$/);
    expect(Date.parse(value)).toBe(Date.parse('2026-09-15T08:30:00.000Z'));
  });

  it('round-trips through Date', () => {
    const now = new Date();
    expect(Date.parse(isoWithOffset(now))).toBe(now.getTime());
  });
});

describe('localDay', () => {
  it('formats the local calendar day', () => {
    expect(localDay(new Date(2026, 8, 15, 23, 59))).toBe('2026-09-15');
    expect(localDay(new Date(2026, 0, 1, 0, 0))).toBe('2026-01-01');
  });
});
