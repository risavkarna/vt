/**
 * The CoSys storage box over SQLite (ADR-0010 §2, plan task 7.1).
 *
 * Two tables, both append only: `records` holds what was admitted, `quarantine` what was refused
 * with its reason. Triggers abort any UPDATE or DELETE on either (with `recursive_triggers` on, so an
 * INSERT OR REPLACE or an upsert is refused too), so the pen-only rule holds in the
 * database itself and not only in this class (ADR-37 §15). Every statement this box prepares passes
 * `penGuard` first, so a future edit that writes an overwrite fails before it reaches SQLite.
 *
 * Records are kept as canonical JSON (sorted keys), the same text their ids are hashed from. Views
 * are folds over the log read back from the table; DataFusion reads the same tables when views grow
 * past what a fold in memory should carry.
 *
 * @module
 */

import Database from 'better-sqlite3';
import { PenLog, penGuard, read, type Rec, type View } from '@cosys/meta';

import { canonicalJson } from '../records';
import type { Appended, Arrival, Quarantined, StorageBox } from './storage';

const SCHEMA = `
create table if not exists records (
  seq integer primary key autoincrement,
  id text not null unique,
  stamp integer not null,
  rec text not null
);
create index if not exists records_stamp on records (stamp);
create table if not exists quarantine (
  seq integer primary key autoincrement,
  rec text not null,
  reason text not null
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

export class SqliteStorageBox implements StorageBox {
  private readonly db: Database.Database;
  private readonly insert: Database.Statement;
  private readonly byId: Database.Statement;
  private readonly all: Database.Statement;
  private readonly upTo: Database.Statement;
  private readonly refuse: Database.Statement;
  private readonly refused: Database.Statement;

  /** `path` is a file, or `:memory:` for a box that lives as long as the process. */
  constructor(
    private readonly arrival: Arrival = () => null,
    path = ':memory:',
  ) {
    this.db = new Database(path);
    this.db.pragma('journal_mode = WAL');
    // Without this, INSERT OR REPLACE removes the held row without firing the delete trigger.
    this.db.pragma('recursive_triggers = on');
    this.db.exec(SCHEMA);
    this.insert = guarded(this.db, 'insert into records (id, stamp, rec) values (?, ?, ?)');
    this.byId = guarded(this.db, 'select rec from records where id = ?');
    this.all = guarded(this.db, 'select rec from records order by seq');
    this.upTo = guarded(this.db, 'select rec from records where stamp <= ? order by seq');
    this.refuse = guarded(this.db, 'insert into quarantine (rec, reason) values (?, ?)');
    this.refused = guarded(this.db, 'select rec, reason from quarantine order by seq');
  }

  append(r: Rec): Promise<Appended> {
    try {
      const reason = this.arrival(r);
      if (reason !== null) {
        this.refuse.run(canonicalJson(r), reason);
        return Promise.resolve({ kind: 'quarantined', reason });
      }
      const held = this.byId.get(r.id) as { rec: string } | undefined;
      if (held) {
        PenLog.of([JSON.parse(held.rec) as Rec]).append(r); // throws on a different record
        return Promise.resolve({ kind: 'held' });
      }
      this.insert.run(r.id, r.stamp, canonicalJson(r));
      return Promise.resolve({ kind: 'added' });
    } catch (err) {
      return Promise.reject(err instanceof Error ? err : new Error(String(err)));
    }
  }

  private rows(asOf?: number): Rec[] {
    const got = (asOf === undefined ? this.all.all() : this.upTo.all(asOf)) as { rec: string }[];
    return got.map((row) => JSON.parse(row.rec) as Rec);
  }

  log(asOf?: number): Promise<PenLog> {
    return Promise.resolve(PenLog.of(this.rows(asOf)));
  }

  view<T>(v: View<T>, asOf?: number): Promise<T> {
    return Promise.resolve(read(v, PenLog.of(this.rows(asOf))));
  }

  quarantined(): Promise<readonly Quarantined[]> {
    const got = this.refused.all() as { rec: string; reason: string }[];
    return Promise.resolve(
      got.map((q) => ({ record: JSON.parse(q.rec) as Rec, reason: q.reason })),
    );
  }

  /** Runs raw SQL against the box's database: for tests that check the triggers hold. */
  unguardedForTests(sql: string): void {
    this.db.exec(sql);
  }

  close(): void {
    this.db.close();
  }
}
