/**
 * The CoSys storage box over SQLite (ADR-0010 §2, plan task 7.1).
 *
 * Two tables, both append only: `records` holds what was appended, `quarantine` what a party set
 * aside, with its reason and time. Triggers abort any UPDATE or DELETE on either (with
 * `recursive_triggers` on, so an INSERT OR REPLACE or an upsert is refused too), so the pen-only rule
 * holds in the database itself and not only in this code (ADR-37 §15). Every statement the box
 * prepares passes `penGuard` first, so a later edit that writes an overwrite fails before it reaches
 * SQLite.
 *
 * Records are kept as the JSON they were appended as, and read back in canonical order through a
 * `PenLog`, which also decides whether a record under a held id is the same one; so the box reads
 * exactly as the in-process box does (the storage suite in `test/boxes/storage.test.ts` checks this). DataFusion reads the same tables
 * when views grow past what a fold in memory should carry.
 *
 * The box itself offers the storage operations and no others (K3 is fenced by their absence), so
 * closing the database and the raw SQL the trigger tests need are on the handle, beside it.
 *
 * @module
 */

import Database from 'better-sqlite3';
import { PenError, PenLog, penGuard, type Rec } from '@cosys/meta';

import type { Quarantined, StorageBox } from './storage';

const SCHEMA = `
create table if not exists records (
  seq integer primary key autoincrement,
  id text not null unique,
  stamp integer not null,
  rec text not null
);
create table if not exists quarantine (
  seq integer primary key autoincrement,
  rec text not null,
  reason text not null,
  at integer not null
);
create trigger if not exists records_no_update before update on records
  begin select raise(abort, 'pen only: records are never updated'); end;
create trigger if not exists records_no_delete before delete on records
  begin select raise(abort, 'pen only: records are never deleted'); end;
create trigger if not exists quarantine_no_update before update on quarantine
  begin select raise(abort, 'pen only: quarantine is never updated'); end;
create trigger if not exists quarantine_no_delete before delete on quarantine
  begin select raise(abort, 'pen only: quarantine is never deleted'); end;
`;

/** Prepares a statement after `penGuard` has read it. */
function guarded(db: Database.Database, sql: string): Database.Statement {
  const refused = penGuard(sql);
  if (refused !== null) throw new Error(refused);
  return db.prepare(sql);
}

/** Runs a statement straight into the database: for a static schema or the trigger tests only. */
function execRaw(db: Database.Database, sql: string): void {
  db.exec(sql);
}

/** A guarded sidecar SQLite file: every prepared statement passes `penGuard` first. */
export interface SqliteMirror {
  all<T>(sql: string, args?: readonly unknown[]): T[];
  run(sql: string, args?: readonly unknown[]): void;
  /** Runs static schema SQL (tables and triggers) unguarded, as the box does on open. */
  exec(sql: string): void;
  close(): void;
}

/**
 * Opens a guarded SQLite file beside a bridge box: the bridge store's records and quarantine are
 * mirrored into it and replayed from it. It is only a mirror; the box's own statements guard the
 * query engine, and these pass the same `penGuard`.
 */
export function openSqliteMirror(path: string): SqliteMirror {
  const db = new Database(path);
  db.pragma('journal_mode = WAL');
  db.pragma('recursive_triggers = on');
  const statements = new Map<string, Database.Statement>();
  const statement = (sql: string): Database.Statement => {
    let s = statements.get(sql);
    if (!s) {
      s = guarded(db, sql);
      statements.set(sql, s);
    }
    return s;
  };
  return {
    all: <T>(sql: string, args: readonly unknown[] = []) => statement(sql).all(...args) as T[],
    run: (sql, args = []) => {
      statement(sql).run(...args);
    },
    exec: (sql) => execRaw(db, sql),
    close: () => db.close(),
  };
}

/** A SQLite storage box and what its owner needs beside it. */
export interface SqliteStorage<B = unknown> {
  readonly box: StorageBox<B>;
  /** Closes the database. The box fails every call after. */
  close(): void;
  /** Runs SQL past `penGuard`, straight into the database: for the tests that the triggers hold. */
  unguardedForTests(sql: string): void;
}

/** Opens a SQLite storage box: `path` is a file, or `:memory:` for one that lives with the process. */
export function openSqliteStorage<B = unknown>(
  path = ':memory:',
  clock: () => number = Date.now,
): SqliteStorage<B> {
  const db = new Database(path);
  db.pragma('journal_mode = WAL');
  // Without this, INSERT OR REPLACE removes the held row without firing the delete trigger.
  db.pragma('recursive_triggers = on');
  db.exec(SCHEMA);
  const insert = guarded(db, 'insert into records (id, stamp, rec) values (?, ?, ?)');
  const byId = guarded(db, 'select rec from records where id = ?');
  const all = guarded(db, 'select rec from records');
  const setAside = guarded(db, 'insert into quarantine (rec, reason, at) values (?, ?, ?)');
  const aside = guarded(db, 'select rec, reason, at from quarantine order by seq');

  const held = (asOf?: number): PenLog<B> => {
    const rows = all.all() as { rec: string }[];
    const log = PenLog.of(rows.map((row) => JSON.parse(row.rec) as Rec<B>));
    return asOf === undefined ? log : log.asOf(asOf);
  };

  const box: StorageBox<B> = {
    append: async (record) => {
      const was = byId.get(record.id) as { rec: string } | undefined;
      if (was) {
        // Held or refused by the same rule as the in-process box: `PenLog`'s.
        try {
          PenLog.of([JSON.parse(was.rec) as Rec<B>]).append(record);
          return 'held';
        } catch (e) {
          if (e instanceof PenError) return { refused: 'id-held' };
          throw e;
        }
      }
      insert.run(record.id, record.stamp, JSON.stringify(record));
      return 'added';
    },
    log: async (asOf) => held(asOf).records(),
    view: async (v, asOf) => v.of(held(asOf).records()),
    quarantine: async (record, reason) => {
      setAside.run(JSON.stringify(record), reason, clock());
    },
    quarantined: async () =>
      (aside.all() as { rec: string; reason: string; at: number }[]).map((q): Quarantined<B> => ({
        record: JSON.parse(q.rec) as Rec<B>,
        reason: q.reason,
        at: q.at,
      })),
  };
  return {
    box,
    close: () => db.close(),
    unguardedForTests: (sql) => execRaw(db, sql),
  };
}
