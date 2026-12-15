import { describe, expect, it } from 'vitest';

import { rowIdTime } from './timeline';
import {
  asHeld,
  asOfDetail,
  mayRunAsOf,
  parseAsOf,
  recordTime,
  ulidTimePrefix,
  viewsOver,
  withAsOf,
} from './as-of';

/** The rewrite both data layers read through as of a time (ADR-37 §14; PLAN M56-15, M56-16). */

describe('the as-of rewrite', () => {
  it('bounds a cut by the ULID time of the moment asked', () => {
    const at = Date.parse('2026-11-25T10:00:00Z');
    expect(rowIdTime(`${ulidTimePrefix(at)}0000000000000000`)).toBe(at);
    expect(ulidTimePrefix(0)).toBe('0000000000');
    expect(() => ulidTimePrefix(-1)).toThrow(RangeError);
    expect(recordTime('2026-11-25T15:45:00+05:45')).toBe(at);
    expect(() => recordTime('yesterday')).toThrow(RangeError);
  });

  it('finds the views over a table, and only those', () => {
    const views = viewsOver(
      [
        ['current_entries', 'CREATE VIEW current_entries AS\nSELECT e.* FROM entries e'],
        ['current_posts', 'CREATE VIEW "current_posts" AS SELECT * FROM "entries" WHERE 1'],
        ['other', 'CREATE VIEW other AS SELECT * FROM entries_archive'],
      ],
      'entries',
    );
    expect(views.map((v) => v.name)).toEqual(['current_entries', 'current_posts']);
    expect(views[0]!.body).toBe('SELECT e.* FROM entries e');
  });

  const views = [{ name: 'current_entries', body: 'SELECT e.* FROM entries e' }];

  it('leaves a query that names neither the table nor a view over it alone', () => {
    expect(withAsOf('SELECT 1 FROM settings', { asOf: 0 }, views, 'entries')).toEqual({
      sql: 'SELECT 1 FROM settings',
      params: [],
    });
  });

  it('puts the cut first, then each view it names over the cut, filtered by valid time', () => {
    const { sql, params } = withAsOf(
      'select "id" from "current_entries"',
      { asOf: 0, validAt: { from: 'a', to: 'b' } },
      views,
      'entries',
    );
    expect(sql).toBe(
      'WITH "entries" AS (SELECT * FROM main."entries" WHERE substr(id, 1, 10) <= ?), ' +
        '"current_entries" AS (SELECT * FROM (SELECT e.* FROM entries e) WHERE ' +
        'julianday(occurred_at) >= julianday(?) AND julianday(occurred_at) < julianday(?)) ' +
        'select "id" from "current_entries"',
    );
    expect(params).toEqual(['0000000000', 'a', 'b']);
  });

  it('cuts the log to exactly the rows a seal names, with the stamp bound when both are asked (PLAN M64-17)', () => {
    const sealed = withAsOf('select "id" from "entries"', { rows: ['A', 'B'] }, views, 'entries', ['entry_refs']);
    expect(sealed.sql).toBe('WITH "entries" AS (SELECT * FROM main."entries" WHERE id IN (?, ?)) select "id" from "entries"');
    expect(sealed.params).toEqual(['A', 'B']);
    const both = withAsOf('select * from entry_refs', { asOf: 0, rows: ['A'] }, views, 'entries', ['entry_refs']);
    expect(both.sql).toBe('WITH "entry_refs" AS (SELECT * FROM main."entry_refs" WHERE substr(entry_id, 1, 10) <= ? AND entry_id IN (?)) select * from entry_refs');
    expect(both.params).toEqual(['0000000000', 'A']);
    // A seal that names nothing reads nothing.
    expect(withAsOf('select * from entries', { rows: [] }, views, 'entries').sql).toContain('WHERE 0)');
  });

  it('reads --as-of seal:<id> as a seal to resolve, and refuses one that names no row id', () => {
    expect(parseAsOf('seal:01ARZ3NDEKTSV4RRFFQ69G5FAV', undefined)).toEqual({ seal: '01ARZ3NDEKTSV4RRFFQ69G5FAV' });
    expect(() => parseAsOf('seal:yesterday', undefined)).toThrow(RangeError);
    expect(asOfDetail({ seal: '01ARZ3NDEKTSV4RRFFQ69G5FAV' })).toBe('as sealed by 01ARZ3NDEKTSV4RRFFQ69G5FAV');
  });

  it('keeps a WITH the query already has, after its own table expressions', () => {
    const { sql } = withAsOf(
      'with recursive x(n) as (select 1) select * from current_entries, x',
      { asOf: 0 },
      views,
      'entries',
    );
    expect(sql.startsWith('WITH RECURSIVE "entries" AS (')).toBe(true);
    expect(sql.endsWith(', x(n) as (select 1) select * from current_entries, x')).toBe(true);
  });

  it('cuts nothing with no record time: valid time alone filters everything held', () => {
    const { sql, params } = withAsOf(
      'select * from current_entries',
      { validAt: { at: 't' } },
      views,
      'entries',
    );
    expect(sql).not.toContain('substr(id');
    expect(params).toEqual(['t']);
  });

  it('reads --as-of and --valid-at as typed, now as everything held, and refuses anything else', () => {
    expect(parseAsOf(undefined, undefined)).toEqual({});
    expect(parseAsOf('now', undefined)).toEqual({});
    expect(parseAsOf('2026-11-25T10:00:00+05:45', undefined)).toEqual({
      asOf: '2026-11-25T10:00:00+05:45',
    });
    expect(parseAsOf(undefined, '2026-11-01T00:00:00Z/2026-11-02T00:00:00Z')).toEqual({
      validAt: { from: '2026-11-01T00:00:00Z', to: '2026-11-02T00:00:00Z' },
    });
    expect(parseAsOf(undefined, '2026-11-01T08:00:00+05:45')).toEqual({
      validAt: { at: '2026-11-01T08:00:00+05:45' },
    });
    expect(() => parseAsOf('yesterday', undefined)).toThrow(/--as-of/);
    expect(() => parseAsOf(undefined, '2026-11-02T00:00:00Z/2026-11-01T00:00:00Z')).toThrow(
      /ends after/,
    );
    expect(() => parseAsOf(undefined, 'a/b/c')).toThrow(/--valid-at/);
  });

  it('names an as-of read in its audit line, and says nothing for a read of everything held', () => {
    expect(asOfDetail({})).toBeUndefined();
    expect(asOfDetail({ asOf: '2026-11-25T10:00:00+05:45' })).toBe(
      'as of 2026-11-25T10:00:00+05:45',
    );
    expect(asOfDetail({ asOf: 't', validAt: { from: 'a', to: 'b' } })).toBe('as of t; valid a/b');
  });

  it('says a read cut by a time is as held, and a sealed or current read is not (PLAN M63-2)', () => {
    expect(asHeld({ asOf: '2026-11-25T10:00:00+05:45' })).toMatch(
      /^as held: the record this device held as of 2026-11-25T10:00:00\+05:45, by the times its writers stamped/,
    );
    expect(asHeld({})).toBeUndefined();
    expect(asHeld({ validAt: { at: '2026-11-25T10:00:00+05:45' } })).toBeUndefined();
    expect(asHeld({ seal: '01ARZ3NDEKTSV4RRFFQ69G5FAV' })).toBeUndefined();
    expect(asHeld({ asOf: 't', seal: '01ARZ3NDEKTSV4RRFFQ69G5FAV' })).toBeUndefined();
  });

  it('cuts an index of the log by the stamp of the row each entry belongs to', () => {
    const { sql, params } = withAsOf('select * from entry_refs', { asOf: 0 }, views, 'entries', [
      'entry_refs',
    ]);
    expect(sql).toBe(
      'WITH "entry_refs" AS (SELECT * FROM main."entry_refs" WHERE substr(entry_id, 1, 10) <= ?) select * from entry_refs',
    );
    expect(params).toEqual(['0000000000']);
  });

  it('lets through reads, transaction control and the inserts it lists, and nothing else', () => {
    const allowed = [{ table: 'clinic_audit', why: 'C4' }];
    expect(mayRunAsOf('select 1', allowed)).toBe(true);
    expect(mayRunAsOf('BEGIN', allowed)).toBe(true);
    expect(mayRunAsOf('insert into "clinic_audit" ("id") values (?)', allowed)).toBe(true);
    expect(mayRunAsOf('insert into "patient_entries" ("id") values (?)', allowed)).toBe(false);
    expect(mayRunAsOf('update "clinic_audit" set "detail" = ?', allowed)).toBe(false);
    expect(mayRunAsOf('delete from "clinic_audit"', allowed)).toBe(false);
    expect(mayRunAsOf('drop table "clinic_audit"', allowed)).toBe(false);
  });
});
