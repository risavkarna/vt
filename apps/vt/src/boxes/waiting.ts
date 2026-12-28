/**
 * What waits at a door, kept on disk (ADR-0010, amendment of 2026-12-28; laws C5 and C6).
 *
 * A record that names one the store does not hold yet waits, and its sender is told it was
 * delivered, so the sender does not offer it again. Kept in memory only, a restart lost it for good:
 * fair delivery needs the receiver to keep what it acknowledged. This box keeps it before the
 * acknowledgement goes out, and hands it back to the door at the next boot.
 *
 * Pen only, as every table is (law A4): a record that stops waiting gets a second row saying so, and
 * what still waits is the fold of the rows. No view reads it; a record here is in no store yet.
 *
 * @module
 */

import type { Rec } from '@cosys/meta';

import { sha256 } from '../records';
import { openSqliteMirror } from './sqlite';

export interface WaitingBox {
  /** What waits, in the order it came. */
  load(): Rec[];
  /** Keeps a record that waits, by its whole text. Returns once it is on disk. */
  keep(text: string): void;
  /** Marks a record as waiting no longer: the store or the quarantine holds it. */
  done(text: string): void;
  close(): void;
}

const SCHEMA = `
create table if not exists waits (
  seq integer primary key autoincrement,
  event text not null check (event in ('waits', 'done')),
  digest text not null,
  rec text
);
create trigger if not exists waits_no_update before update on waits
  begin select raise(abort, 'pen only: waits is never updated'); end;
create trigger if not exists waits_no_delete before delete on waits
  begin select raise(abort, 'pen only: waits is never deleted'); end;
`;

/** Opens the waiting box at `path`, a file or `:memory:`. Both stacks use it. */
export function openWaiting(path: string): WaitingBox {
  const db = openSqliteMirror(path);
  db.exec(SCHEMA);
  return {
    load: () => {
      const waits = new Map<string, string>();
      for (const row of db.all<{ event: string; digest: string; rec: string | null }>(
        'select event, digest, rec from waits order by seq',
      )) {
        if (row.event === 'waits' && row.rec !== null) waits.set(row.digest, row.rec);
        else waits.delete(row.digest);
      }
      return [...waits.values()].map((text) => JSON.parse(text) as Rec);
    },
    keep: (text) =>
      db.run("insert into waits (event, digest, rec) values ('waits', ?, ?)", [sha256(text), text]),
    done: (text) => db.run("insert into waits (event, digest) values ('done', ?)", [sha256(text)]),
    close: () => db.close(),
  };
}
