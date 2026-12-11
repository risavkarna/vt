/**
 * The SQLite storage box (ADR-0010 §2, plan 7.1) beyond the storage suite it passes with every box
 * (`storage.test.ts`): pen only holds in the database itself, and a box reopened from its file holds
 * what it held.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Rec } from '@cosys/meta';
import { describe, expect, test } from 'vitest';

import { openSqliteStorage } from '../../src/boxes/sqlite';

const r: Rec<{ n: number }> = {
  id: 'r1',
  concept: 'c@1',
  author: 'a',
  stamp: 1,
  entity: 'e',
  refs: [],
  body: { n: 1 },
};

describe('the SQLite storage box', () => {
  test('refuses UPDATE, DELETE, INSERT OR REPLACE and upserts in the database itself', async () => {
    const db = openSqliteStorage(':memory:', () => 5);
    await db.box.append(r);
    await db.box.quarantine({ ...r, id: 'r2', author: 'mallory' }, 'not on the roll');
    const refused = [
      "update records set stamp = 2 where id = 'r1'",
      'delete from records',
      "update quarantine set reason = 'fine'",
      'delete from quarantine',
      "insert or replace into records (id, stamp, rec) values ('r1', 1, '{}')",
      "insert into records (id, stamp, rec) values ('r1', 1, '{}') on conflict (id) do update set rec = excluded.rec",
    ];
    for (const sql of refused) expect(() => db.unguardedForTests(sql), sql).toThrow(/pen only/);
    expect(await db.box.log()).toEqual([r]);
    expect(await db.box.quarantined()).toEqual([
      { record: { ...r, id: 'r2', author: 'mallory' }, reason: 'not on the roll', at: 5 },
    ]);
    db.close();
  });

  test('a box reopened from its file holds what it held, and still refuses a different record', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vt-sqlite-'));
    try {
      const path = join(dir, 'party.db');
      const a = openSqliteStorage<{ n: number }>(path);
      expect(await a.box.append(r)).toBe('added');
      a.close();
      const b = openSqliteStorage<{ n: number }>(path);
      expect(await b.box.log()).toEqual([r]);
      expect(await b.box.append({ ...r })).toBe('held');
      expect(await b.box.append({ ...r, body: { n: 2 } })).toEqual({ refused: 'id-held' });
      b.close();
    } finally {
      rmSync(dir, { recursive: true });
    }
  });
});
