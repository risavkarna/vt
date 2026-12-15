/**
 * The timeline's clock and order (ADR-35 §2, ADR-03 §B as amended; PLAN M51-5).
 *
 * **The stamp is the row's id.** Every row already carries a ULID, signed with the row, whose first
 * ten characters are a time in milliseconds. A row's place on the timeline is that time, then the
 * device that wrote it, then the id: two computers that hold the same rows put them in the same
 * order, whenever and however each row arrived.
 *
 * **The clock is a hybrid logical clock folded into that time.** A new row's time is the wall clock,
 * or just past the latest row this computer already holds if that is later. So a row is placed
 * after everything its writer had seen when it wrote it, a computer whose clock is behind writes
 * after the rows it has heard from the others (the receive rule), and one device's ids only ever
 * move forward, which the per-device cursors of the sync rely on. Where Kulkarni's clock keeps a
 * counter beside the wall time, this moves the time on by one millisecond, which keeps the order
 * and needs no field the older versions do not know: a payload with a field added is refused by a
 * phone on an older version, because the payload schemas are strict, and an id is not.
 *
 * **A clock far ahead is not followed.** A row from another device stamped more than
 * `ROW_CLOCK_MAX_AHEAD_MS` past this computer's wall clock (a phone set to the wrong year) still
 * takes its place by its own time, but does not drag every later row here forward with it. This
 * computer's own rows are always followed, so its ids never go back.
 *
 * Pure: the caller reads the latest ids it holds and passes them in.
 *
 * @module
 */

/** How far past this computer's clock another device's row may be and still move the clock on. */
export const ROW_CLOCK_MAX_AHEAD_MS = 24 * 60 * 60 * 1000;

const ENCODING = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const TIME_LENGTH = 10;

/** The time in a ULID's first ten characters, or null for anything that is not one. */
export function rowIdTime(id: string | null | undefined): number | null {
  if (typeof id !== 'string' || id.length !== 26) return null;
  let time = 0;
  for (const char of id.slice(0, TIME_LENGTH)) {
    const value = ENCODING.indexOf(char);
    if (value < 0) return null;
    time = time * 32 + value;
  }
  return time;
}

/**
 * The greatest id at `time`: every id whose time is at or before it compares at or below this as
 * text, so a query can ask for the latest row no later than a time.
 */
export function lastIdAt(time: number): string {
  let remaining = Math.floor(time);
  let out = '';
  for (let i = 0; i < TIME_LENGTH; i += 1) {
    out = ENCODING[remaining % 32] + out;
    remaining = Math.floor(remaining / 32);
  }
  return `${out}${'Z'.repeat(16)}`;
}

export interface RowClockInput {
  /** This computer's wall clock, in milliseconds. */
  readonly now: number;
  /** The latest id this device wrote, or null. */
  readonly own: string | null;
  /** The latest id another device wrote that this computer holds, or null. */
  readonly others: string | null;
  /**
   * A time this device has told another it will not stamp at or before again (ADR-35 §3: the clock a
   * desk is heard at is a promise), or null.
   */
  readonly floor?: number | null;
  readonly maxAheadMs?: number;
}

/** The time to give a new row's id (`ulid(time)`): the wall clock, or just past what is held. */
export function nextRowTime({ now, own, others, floor = null, maxAheadMs = ROW_CLOCK_MAX_AHEAD_MS }: RowClockInput): number {
  let time = Math.floor(now);
  if (floor !== null) time = Math.max(time, Math.floor(floor) + 1);
  const ownTime = rowIdTime(own);
  if (ownTime !== null) time = Math.max(time, ownTime + 1);
  const othersTime = rowIdTime(others);
  if (othersTime !== null && othersTime <= now + maxAheadMs) time = Math.max(time, othersTime + 1);
  return time;
}

/** What the timeline orders a row by. */
export interface TimelineRow {
  readonly id: string;
  readonly deviceId: string;
}

const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Negative, zero or positive as `a` comes before, with, or after `b` on the timeline: by the time
 * in its id, then by device, then by id. A row from before the clock orders the same way, by its
 * id's time, so the old rows and the new are on one timeline with no migration.
 */
export function compareTimeline(a: TimelineRow, b: TimelineRow): number {
  // Crockford's alphabet is in code-unit order, so the ids' first ten characters compare as their times do.
  const time = compareText(a.id.slice(0, TIME_LENGTH), b.id.slice(0, TIME_LENGTH));
  if (time !== 0) return time;
  const device = compareText(a.deviceId, b.deviceId);
  return device !== 0 ? device : compareText(a.id, b.id);
}

/** The rows in timeline order, as a new array. */
export function timelineOrder<T extends TimelineRow>(rows: readonly T[]): T[] {
  return [...rows].sort(compareTimeline);
}
