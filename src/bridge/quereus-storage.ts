/**
 * The bridge storage box over Quereus (ADR-0010 §3, plan task 7.3, first slice): the same storage
 * box as `src/boxes/sqlite.ts`, with GotChoices' SQL engine underneath, at the version ADR-0010's
 * 2026-12-11 amendment pins (Quereus 6.1.1). This folder is the bridge: the only place in vt that
 * imports a GotChoices package (`test/bridge/fence.test.ts`).
 *
 * Two tables, as in the SQLite box. A `check on update, delete (false)` constraint on each refuses
 * every UPDATE and DELETE in the database itself. Quereus 6.1.1 does not run that check for
 * `INSERT OR REPLACE`, which removes the held row without it, so that one path is held only by
 * `penGuard`, which reads every statement this box runs first (the gap is a test in
 * `test/bridge/quereus-storage.test.ts`, so a Quereus that closes it shows up there).
 *
 * This slice keeps the tables in Quereus's memory module, so a box lives with its process. Optimystic
 * underneath, and a Sereus strand around it, are the rest of 7.3.
 *
 * With a path (the daemon's bridge stack), the box is backed by SQLite (ADR-0010 amendment of
 * 2026-12-15: the bridge store's backend is SQLite, per peer file): every added or quarantined
 * record is mirrored into the SQLite file in the same tables, and opening the box replays them
 * into Quereus. Quereus stays the query engine; SQLite is the durable hold. A restarted bridge
 * daemon therefore reads what it held, which the in-memory slice could not promise. Optimystic's
 * own SQLite backend, when 7.3 lands it underneath, replaces this mirror, not the box interface.
 *
 * @module
 */

import { Database } from '@quereus/quereus';
import { PenError, PenLog, penGuard, type Rec } from '@cosys/meta';
import Sqlite from 'better-sqlite3';

import type { Quarantined, StorageBox } from '../boxes/storage';

const SCHEMA = [
  `create table records (id text primary key, stamp integer not null, rec text not null,
     constraint pen_only check on update, delete (false))`,
  `create table quarantine (seq integer primary key, rec text not null, reason text not null,
     at integer not null, constraint pen_only check on update, delete (false))`,
];

/** A Quereus storage box and what its owner needs beside it. */
export interface QuereusStorage<B = unknown> {
  readonly box: StorageBox<B>;
  /** Closes the SQLite backend, if any. The box fails every call after. */
  close(): void;
  /** Runs SQL past `penGuard`, straight into the database: for the tests of what the database holds. */
  unguardedForTests(sql: string): Promise<void>;
}

const MIRROR_SCHEMA = `
create table if not exists records (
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

/**
 * Opens a Quereus storage box, its tables in Quereus's memory module. With `path`, a SQLite file
 * backs the box: held records replay from it on open and new ones mirror into it.
 */
export async function openQuereusStorage<B = unknown>(
  clock: () => number = Date.now,
  path?: string,
): Promise<QuereusStorage<B>> {
  const db = new Database();
  for (const sql of SCHEMA) await db.exec(sql);
  /** Every statement passes `penGuard` before Quereus sees it. */
  const guard = (sql: string): string => {
    const refused = penGuard(sql);
    if (refused !== null) throw new Error(refused);
    return sql;
  };
  const INSERT = guard('insert into records (id, stamp, rec) values (?, ?, ?)');
  const BY_ID = guard('select rec from records where id = ?');
  const ALL = guard('select rec from records');
  const ASIDE = guard('insert into quarantine (seq, rec, reason, at) values (?, ?, ?, ?)');
  const ASIDE_ALL = guard('select rec, reason, at from quarantine order by seq');
  const COUNT = guard('select count(*) as n from quarantine');

  const rows = async <T>(sql: string, args: unknown[] = []): Promise<T[]> => {
    const out: T[] = [];
    for await (const row of db.eval(sql, args as never)) out.push(row as T);
    return out;
  };

  // The SQLite backend (path given): replay held rows into Quereus now; mirror new ones below.
  const mirror = path !== undefined && path !== ':memory:' ? new Sqlite(path) : null;
  let mirrorClosed = false;
  if (mirror !== null) {
    mirror.exec(MIRROR_SCHEMA);
    const heldRows = mirror
      .prepare('select id, stamp, rec from records order by stamp, id')
      .all() as { id: string; stamp: number; rec: string }[];
    for (const r of heldRows) await db.exec(INSERT, [r.id, r.stamp, r.rec] as never);
    const aside = mirror
      .prepare('select seq, rec, reason, at from quarantine order by seq')
      .all() as { seq: number; rec: string; reason: string; at: number }[];
    for (const q of aside) await db.exec(ASIDE, [q.seq, q.rec, q.reason, q.at] as never);
  }
  const mirrorInsert = mirror?.prepare('insert into records (id, stamp, rec) values (?, ?, ?)');
  const mirrorAside = mirror?.prepare(
    'insert into quarantine (seq, rec, reason, at) values (?, ?, ?, ?)',
  );
  const held = async (asOf?: number): Promise<PenLog<B>> => {
    const log = PenLog.of(
      (await rows<{ rec: string }>(ALL)).map((r) => JSON.parse(r.rec) as Rec<B>),
    );
    return asOf === undefined ? log : log.asOf(asOf);
  };
  // Quereus runs one statement at a time per database; a box's calls queue behind each other.
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(f: () => Promise<T>): Promise<T> => {
    const next = queue.then(f, f);
    queue = next.catch(() => undefined);
    return next;
  };

  const box: StorageBox<B> = {
    append: (record) =>
      serial(async () => {
        const [was] = await rows<{ rec: string }>(BY_ID, [record.id]);
        if (was) {
          try {
            PenLog.of([JSON.parse(was.rec) as Rec<B>]).append(record);
            return 'held' as const;
          } catch (e) {
            if (e instanceof PenError) return { refused: 'id-held' as const };
            throw e;
          }
        }
        await db.exec(INSERT, [record.id, record.stamp, JSON.stringify(record)] as never);
        mirrorInsert?.run(record.id, record.stamp, JSON.stringify(record));
        return 'added' as const;
      }),
    log: (asOf) => serial(async () => (await held(asOf)).records()),
    view: (v, asOf) => serial(async () => v.of((await held(asOf)).records())),
    quarantine: (record, reason) =>
      serial(async () => {
        const [{ n }] = (await rows<{ n: number | bigint }>(COUNT)) as [{ n: number | bigint }];
        const seq = Number(n) + 1;
        const at = clock();
        await db.exec(ASIDE, [seq, JSON.stringify(record), reason, at] as never);
        mirrorAside?.run(seq, JSON.stringify(record), reason, at);
      }),
    quarantined: () =>
      serial(async () =>
        (await rows<{ rec: string; reason: string; at: number | bigint }>(ASIDE_ALL)).map(
          (q): Quarantined<B> => ({
            record: JSON.parse(q.rec) as Rec<B>,
            reason: q.reason,
            at: Number(q.at),
          }),
        ),
      ),
  };
  return {
    box,
    close: () => {
      if (mirrorClosed) return;
      mirrorClosed = true;
      mirror?.close();
    },
    unguardedForTests: (sql) => serial(() => db.exec(sql)),
  };
}
