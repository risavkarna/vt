import { describe, expect, it } from 'vitest';

import { compareTimeline, lastIdAt, nextRowTime, ROW_CLOCK_MAX_AHEAD_MS, rowIdTime, timelineOrder, type TimelineRow } from './timeline';

const ENCODING = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
/** A ULID at `time`, with `tail` as its random part, so a test reads what it orders. */
function idAt(time: number, tail = '0000000000000000'): string {
  let remaining = time;
  let out = '';
  for (let i = 0; i < 10; i += 1) {
    out = ENCODING[remaining % 32] + out;
    remaining = Math.floor(remaining / 32);
  }
  return out + tail;
}

const NOW = Date.UTC(2026, 10, 6, 9, 0, 0);

describe("the row clock (ADR-35 §2; PLAN M51-5)", () => {
  it('reads the time back out of an id, and nothing out of what is not one', () => {
    expect(rowIdTime(idAt(NOW))).toBe(NOW);
    expect(rowIdTime('not-a-ulid')).toBeNull();
    expect(rowIdTime(null)).toBeNull();
    expect(rowIdTime(`I${idAt(NOW).slice(1)}`)).toBeNull();
  });

  it('bounds a query for the latest row no later than a time', () => {
    expect(rowIdTime(lastIdAt(NOW))).toBe(NOW);
    expect(idAt(NOW, 'ZZZZZZZZZZZZZZZY') <= lastIdAt(NOW)).toBe(true);
    expect(idAt(NOW + 1) > lastIdAt(NOW)).toBe(true);
  });

  it('is the wall clock when nothing held is later', () => {
    expect(nextRowTime({ now: NOW, own: null, others: null })).toBe(NOW);
    expect(nextRowTime({ now: NOW, own: idAt(NOW - 5000), others: idAt(NOW - 10) })).toBe(NOW);
  });

  it('writes after what it has heard when its own clock is behind (the receive rule)', () => {
    const heard = idAt(NOW + 60_000);
    expect(nextRowTime({ now: NOW, own: idAt(NOW - 1), others: heard })).toBe(NOW + 60_001);
  });

  it('never gives one device an id at or before its last, whatever its clock does', () => {
    let own: string | null = null;
    let last = -1;
    for (const now of [NOW, NOW, NOW - 3_600_000, NOW + 5, NOW + 5, NOW - 1]) {
      const time = nextRowTime({ now, own, others: null });
      expect(time).toBeGreaterThan(last);
      last = time;
      own = idAt(time);
    }
  });

  it('stamps past a clock it promised, even when its wall clock is behind it', () => {
    expect(nextRowTime({ now: NOW, own: null, others: null, floor: NOW + 30_000 })).toBe(NOW + 30_001);
    expect(nextRowTime({ now: NOW, own: null, others: null, floor: NOW - 30_000 })).toBe(NOW);
  });

  it('follows its own rows even far ahead, but not another device far ahead', () => {
    const farAhead = NOW + ROW_CLOCK_MAX_AHEAD_MS + 1;
    expect(nextRowTime({ now: NOW, own: null, others: idAt(farAhead) })).toBe(NOW);
    expect(nextRowTime({ now: NOW, own: idAt(farAhead), others: null })).toBe(farAhead + 1);
    expect(nextRowTime({ now: NOW, own: null, others: idAt(NOW + ROW_CLOCK_MAX_AHEAD_MS) })).toBe(NOW + ROW_CLOCK_MAX_AHEAD_MS + 1);
  });
});

describe('the timeline (ADR-35 §2; PLAN M51-5)', () => {
  const rows: TimelineRow[] = [
    { id: idAt(NOW + 2, 'ZZZZZZZZZZZZZZZZ'), deviceId: 'desk-a' },
    { id: idAt(NOW, 'ZZZZZZZZZZZZZZZZ'), deviceId: 'desk-a' },
    { id: idAt(NOW, '0000000000000000'), deviceId: 'desk-b' },
    { id: idAt(NOW, '1111111111111111'), deviceId: 'desk-a' },
    { id: idAt(NOW - 1, 'ZZZZZZZZZZZZZZZZ'), deviceId: 'phone' },
  ];

  it('orders by the time in the id, then the device, then the id', () => {
    expect(timelineOrder(rows).map((row) => `${row.deviceId}@${rowIdTime(row.id)! - NOW}:${row.id.slice(10, 11)}`)).toEqual(['phone@-1:Z', 'desk-a@0:1', 'desk-a@0:Z', 'desk-b@0:0', 'desk-a@2:Z']);
  });

  it('is one order on every computer, whatever order the rows arrived in', () => {
    const expected = timelineOrder(rows);
    for (let shift = 0; shift < rows.length; shift += 1) {
      const arrived = [...rows.slice(shift), ...rows.slice(0, shift)].reverse();
      expect(timelineOrder(arrived)).toEqual(expected);
    }
    expect(compareTimeline(rows[0]!, rows[0]!)).toBe(0);
  });

  it('places a row written after hearing another after it, even from a computer whose clock is behind', () => {
    const heard: TimelineRow = { id: idAt(NOW + 60_000, '0000000000000000'), deviceId: 'desk-z' };
    const written: TimelineRow = { id: idAt(nextRowTime({ now: NOW, own: null, others: heard.id }), '0000000000000000'), deviceId: 'desk-a' };
    expect(compareTimeline(heard, written)).toBeLessThan(0);
  });
});
