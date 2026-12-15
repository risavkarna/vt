import { describe, expect, it } from 'vitest';

import { rowIdSchema, syncEntrySchema } from './row';

/**
 * A row's id on the wire (PLAN M56-19's review). The fork rule scores a branch by its greatest id
 * as text (`@tapp/data`'s `0035_`), so an id that is not an upper-case ULID would sort after every
 * real one and win every fork it entered; a peer's row with one is refused where it arrives.
 */
describe('a row id as it travels', () => {
  const ULID = '01JC0000000000000000000000';
  const BAD = [
    '01jc0000000000000000000000',
    '01JC000000000000000000000',
    '01JC00000000000000000000000',
    '01JC000000000000000000000U',
    '81JC0000000000000000000000',
    '',
  ];

  it('is an upper-case ULID and nothing else', () => {
    expect(rowIdSchema.safeParse(ULID).success).toBe(true);
    expect(rowIdSchema.safeParse('7ZZZZZZZZZZZZZZZZZZZZZZZZZ').success).toBe(true);
    for (const id of BAD) expect(rowIdSchema.safeParse(id).success).toBe(false);
  });

  it('refuses a row whose id, or an id it names, is not one', () => {
    const row = {
      id: ULID,
      kind: 'tombstone',
      occurredAt: '2026-09-16T07:15:00.000+05:45',
      recordedAt: '2026-09-16T07:16:00.000+05:45',
      deviceId: 'device-one',
      source: 'manual',
      supersedesId: null,
      targetId: null,
      payload: '{}',
      glucoseMgdl: null,
      aiModelId: null,
      aiSuggestion: null,
    };
    expect(syncEntrySchema.safeParse(row).success).toBe(true);
    for (const id of BAD) {
      expect(syncEntrySchema.safeParse({ ...row, id }).success).toBe(false);
      expect(syncEntrySchema.safeParse({ ...row, supersedesId: id }).success).toBe(false);
      expect(syncEntrySchema.safeParse({ ...row, targetId: id }).success).toBe(false);
    }
  });
});
