/**
 * What the Quereus database itself holds under the bridge storage box (plan 7.3), past `penGuard`:
 * UPDATE and DELETE are refused by its `check on update, delete` constraints. `INSERT OR REPLACE` is
 * not, in Quereus 6.1.1, so `penGuard` alone holds that path; the last test records the gap, and
 * fails the day a Quereus release closes it, so the box's comment can say so.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { penGuard, type Rec } from '@cosys/meta';
import { describe, expect, it } from 'vitest';

import { openQuereusStorage } from '../../src/bridge/quereus-storage';
import { keeps } from '../support/law';

const r: Rec<{ n: number }> = {
  id: 'r1',
  concept: 'vote@1',
  author: 'k1',
  stamp: 1,
  entity: 'e1',
  refs: [],
  body: { n: 1 },
};

describe('the Quereus bridge box, past its guard', () => {
  keeps('K3', 'the database refuses an UPDATE or a DELETE on either table', async () => {
    const q = await openQuereusStorage<{ n: number }>(() => 0);
    await q.box.append(r);
    await q.box.quarantine(r, 'test');
    for (const sql of [
      "update records set stamp = 9 where id = 'r1'",
      "delete from records where id = 'r1'",
      "update quarantine set reason = 'x'",
      'delete from quarantine',
    ])
      await expect(q.unguardedForTests(sql)).rejects.toThrow(/pen_only/);
    expect(await q.box.log()).toEqual([r]);
    expect((await q.box.quarantined()).map((x) => x.reason)).toEqual(['test']);
  });

  it('INSERT OR REPLACE gets past Quereus 6.1.1, so penGuard refuses it before Quereus sees it', async () => {
    const sql = "insert or replace into records values ('r1', 9, '{}')";
    expect(penGuard(sql)).not.toBeNull();
    const q = await openQuereusStorage<{ n: number }>(() => 0);
    await q.box.append(r);
    await q.unguardedForTests(sql);
    // The held record was overwritten: the database alone did not stop it.
    expect(await q.box.log()).not.toEqual([r]);
  });

  it('with a path, the SQLite backend holds the records across a reopen', async () => {
    const root = mkdtempSync(join(tmpdir(), 'vt-bridge-store-'));
    const path = join(root, 'bridge-store.sqlite');
    try {
      const first = await openQuereusStorage<{ n: number }>(() => 0, path);
      await first.box.append(r);
      await first.box.quarantine(r, 'held aside');
      first.close();
      const second = await openQuereusStorage<{ n: number }>(() => 0, path);
      expect(await second.box.log()).toEqual([r]);
      expect(await second.box.quarantined()).toEqual([
        { record: r, reason: 'held aside', at: 0 },
      ]);
      // Appending after the reopen continues the quarantine numbering, not over it.
      await second.box.quarantine(r, 'again');
      expect((await second.box.quarantined()).map((q) => q.reason)).toEqual(['held aside', 'again']);
      second.close();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
