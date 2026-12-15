import { count, eq, sql } from 'drizzle-orm';
import type { SqliteRemoteDatabase } from 'drizzle-orm/sqlite-proxy';
import { afterEach, describe, expect, it } from 'vitest';

/**
 * ADR-02 §E: every executor must pass this suite before it is wired in.
 *
 * It exists because `drizzle-orm/op-sqlite` failed silently on op-sqlite v18 — rows it
 * could not read came back as `[]`, indistinguishable from a query that genuinely matched
 * nothing. The cases below make that distinction explicit, and cover the three shapes a
 * driver has to get right: statements that return no rows, result sets read back as arrays
 * of column values, and single-row `get`.
 *
 * **Shared since PLAN M13-A2.** It was `apps/tapp/test/support/executor-conformance.ts`,
 * written against TApp's migrations and its `settings` table. The clinic app has a second
 * executor (Tauri IPC over `rusqlite` with SQLCipher) and its own migrations, so the cases
 * are unchanged and what they run against is an argument: each app hands in its executor, its
 * migration runner and a key/value table of the same shape. TApp's two executors still run
 * every case from `apps/tapp/src/data/db/executor-conformance.test.ts`.
 */

/** A drizzle handle over the executor under test. */
export type ConformanceDatabase = SqliteRemoteDatabase<Record<string, never>>;

/** One opened database, and a way to reach it that does not go through the executor. */
export interface ConformanceHandle {
  readonly db: ConformanceDatabase;
  /** A write straight to the database, bypassing the executor under test. */
  write(statement: string, params?: readonly unknown[]): Promise<void>;
  /** One value read straight from the database, bypassing the executor under test. */
  scalar(statement: string): Promise<unknown>;
  close(): Promise<void> | void;
}

export interface ConformanceSubject {
  open(): Promise<ConformanceHandle>;
  migrate(db: ConformanceDatabase): Promise<{ readonly applied: readonly string[] }>;
  appliedMigrations(db: ConformanceDatabase): Promise<readonly string[]>;
  /**
   * `work` is given the handle to use inside the transaction. TApp's holds the connection for
   * the transaction's length, so a statement on the outer handle would wait for it.
   */
  transaction<T>(db: ConformanceDatabase, work: (db: ConformanceDatabase) => Promise<T>): Promise<T>;
  /**
   * The key/value table every app has, and its name in SQL for the raw writes. TApp's is
   * `settings`, the clinic's `clinic_settings`; both are `key` (primary key), `value` and
   * `updated_at`, all text.
   */
  readonly keyValue: { readonly table: unknown; readonly name: string };
}

export function describeExecutorConformance(label: string, subject: ConformanceSubject): void {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const settings = subject.keyValue.table as any;
  const name = subject.keyValue.name;

  describe(`executor conformance: ${label}`, () => {
    const handles: ConformanceHandle[] = [];
    const open = async () => {
      const handle = await subject.open();
      handles.push(handle);
      return handle;
    };

    afterEach(async () => {
      for (const handle of handles.splice(0)) await handle.close();
    });

    it('runs a statement that returns no rows', async () => {
      const { db, scalar } = await open();
      await db.run(sql.raw('create table t (a text, b integer)'));
      expect(await scalar("select count(*) as n from sqlite_master where name = 't'")).toBe(1);
    });

    it('tells an empty result apart from a result it could not read', async () => {
      const { db, write } = await open();
      await subject.migrate(db);

      // Genuinely empty.
      expect(await db.select({ key: settings.key }).from(settings)).toEqual([]);

      await write(`insert into ${name} (key, value, updated_at) values (?, ?, ?)`, [
        'units.glucose',
        '"mg/dL"',
        '2026-09-15T00:00:00.000+05:45',
      ]);

      // Readable: a driver that cannot read rows would still answer [] here.
      expect(await db.select({ key: settings.key }).from(settings)).toEqual([
        { key: 'units.glucose' },
      ]);
      expect((await db.select({ value: count() }).from(settings))[0]?.value).toBe(1);
    });

    it('returns a single row for get, and nothing when there is no match', async () => {
      const { db, write } = await open();
      await subject.migrate(db);
      await write(`insert into ${name} (key, value, updated_at) values (?, ?, ?)`, [
        'locale',
        '"ne"',
        '2026-09-15T00:00:00.000+05:45',
      ]);

      const found = await db
        .select({ key: settings.key, value: settings.value })
        .from(settings)
        .where(eq(settings.key, 'locale'))
        .limit(1);
      expect(found).toEqual([{ key: 'locale', value: '"ne"' }]);

      const missing = await db
        .select({ key: settings.key })
        .from(settings)
        .where(eq(settings.key, 'absent'))
        .limit(1);
      expect(missing).toEqual([]);
    });

    it('maps columns by position, not by chance', async () => {
      const { db } = await open();
      await subject.migrate(db);
      await db
        .insert(settings)
        .values({ key: 'a', value: 'first', updatedAt: '2026-09-15T00:00:00.000+05:45' });

      // Deliberately not the declaration order.
      const rows = await db
        .select({ value: settings.value, updatedAt: settings.updatedAt, key: settings.key })
        .from(settings);
      expect(rows).toEqual([
        { value: 'first', updatedAt: '2026-09-15T00:00:00.000+05:45', key: 'a' },
      ]);
    });

    it('applies migrations exactly once across restarts', async () => {
      const { db } = await open();
      const first = await subject.migrate(db);
      const second = await subject.migrate(db);

      expect(first.applied.length).toBeGreaterThan(0);
      expect(second.applied).toEqual([]);
      expect(await subject.appliedMigrations(db)).toEqual([...first.applied].sort());
    });

    it('rolls back a failed transaction', async () => {
      const { db } = await open();
      await subject.migrate(db);
      await expect(
        subject.transaction(db, async (db) => {
          await db
            .insert(settings)
            .values({ key: 'x', value: '1', updatedAt: '2026-09-15T00:00:00.000+05:45' });
          throw new Error('rollback please');
        }),
      ).rejects.toThrow('rollback please');

      expect(await db.select({ key: settings.key }).from(settings)).toEqual([]);
    });
  });
}
