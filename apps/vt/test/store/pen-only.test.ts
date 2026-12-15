/**
 * Plan task 1.2, the pen-only store: laws A4 and T1.
 *
 * A4: no `UPDATE`, `DELETE`, `REPLACE`, `INSERT OR REPLACE` or upsert reaches a stored record. The
 * SQLite box refuses each twice: `penGuard` reads every statement before it is prepared, and the
 * database's own triggers abort any that get past. SQL reaches a database only through that box.
 *
 * T1: for every store and every step through a door, L ⊆ next(L): every record a store held before
 * the step it holds after, unchanged, and what was set aside stays set aside. The stores are each
 * holder's: the parties of a world on either box, each role's daemon door, and a voter's device.
 */

import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { gen, penGuard, type Gen, type Rec } from '@cosys/meta';
import { expect } from 'vitest';

import { openSqliteStorage } from '../../src/boxes/sqlite';
import { memoryStorage, type StorageBox } from '../../src/boxes/storage';
import { CONCEPTS_FOR, arrivalDoor } from '../../src/daemon/arrival';
import { createElection, type ElectionBody } from '../../src/election/election';
import { VoterDevice } from '../../src/election/vote';
import { World, addressOf, type StorageFor } from '../../src/world';
import { forAllAsync, keeps } from '../support/law';

const json = (x: unknown): string => JSON.stringify(x);

// ── A4: the database refuses every overwrite ───────────────────────────────────────────────────

/** How a statement may be written: keyword case, quoting, a comment in front. Literals keep their case. */
const spell = (rand: () => number, sql: string, table: string): string => {
  const quoted = gen.pick([table, `"${table}"`, `\`${table}\``, `[${table}]`])(rand);
  const casing = gen.pick([
    (s: string) => s,
    (s: string) => s.toUpperCase(),
    (s: string) => s.replace(/\b[a-z]/g, (c) => c.toUpperCase()),
  ])(rand);
  const cased = sql
    .split(/('[^']*')/)
    .map((part) => (part.startsWith("'") ? part : casing(part)))
    .join('');
  const lead = gen.pick(['', '-- a note\n', '/* a note */ ', '\n  '])(rand);
  return lead + cased.replace(/<t>/i, quoted);
};

/** An overwrite of a held row, on either table, in every form the pen rule forbids. */
const overwrite: Gen<{ readonly sql: string; readonly table: string }> = (rand) => {
  const table = gen.pick(['records', 'quarantine'])(rand);
  const held = table === 'records' ? `'r${gen.int(0, 2)(rand)}'` : `${gen.int(1, 2)(rand)}`;
  const k = table === 'records' ? 'id' : 'seq';
  const row =
    table === 'records'
      ? `(id, stamp, rec) values (${held}, 9, '{}')`
      : `(seq, rec, reason, at) values (${held}, '{}', 'x', 0)`;
  const col = table === 'records' ? 'rec' : 'reason';
  const forms = [
    `update <t> set ${col} = 'x'`,
    `update <t> set ${col} = 'x' where ${k} = ${held}`,
    `update or replace <t> set ${col} = 'x' where ${k} = ${held}`,
    `delete from <t>`,
    `delete from <t> where ${k} = ${held}`,
    `replace into <t> ${row}`,
    `insert or replace into <t> ${row}`,
    `insert into <t> ${row} on conflict(${k}) do update set ${col} = excluded.${col}`,
  ];
  return { sql: spell(rand, gen.pick(forms)(rand), table), table };
};

const held = (n: number): Rec<{ n: number }> => ({
  id: `r${n}`,
  concept: 'election@1',
  author: 'o1',
  stamp: n,
  entity: 'e1',
  refs: [],
  body: { n },
});

keeps(
  'A4',
  'the store refuses every overwrite of a record, in code and in the database',
  async () => {
    const seen = new Set<string>();
    await forAllAsync(
      'A4: overwrites',
      overwrite,
      async ({ sql, table }) => {
        seen.add(table);
        // The code layer: the box prepares nothing penGuard refuses.
        if (penGuard(sql) === null) return false;
        // The database layer: run past penGuard, the triggers abort it and nothing changes.
        const db = openSqliteStorage<{ n: number }>(':memory:', () => 0);
        try {
          for (const n of [0, 1, 2]) await db.box.append(held(n));
          await db.box.quarantine(held(7), 'one');
          await db.box.quarantine(held(8), 'two');
          const before = json([await db.box.log(), await db.box.quarantined()]);
          let refused = false;
          try {
            db.unguardedForTests(sql);
          } catch (e) {
            refused = /^pen only: /.test((e as Error).message);
          }
          return refused && json([await db.box.log(), await db.box.quarantined()]) === before;
        } finally {
          db.close();
        }
      },
      { seed: 4, runs: 120 },
    );
    expect([...seen].sort()).toEqual(['quarantine', 'records']);
  },
);

const SRC = fileURLToPath(new URL('../../src/', import.meta.url));
const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? sources(`${dir}${e.name}/`)
      : e.name.endsWith('.ts')
        ? [`${dir}${e.name}`]
        : [],
  );

keeps('A4', 'SQL reaches a database only through the SQLite box, past penGuard', () => {
  const DRIVER = /from ['"](better-sqlite3|node:sqlite|sqlite3|sql\.js)['"]/;
  const talkers = sources(SRC).filter((f) => DRIVER.test(readFileSync(f, 'utf8')));
  expect(talkers.map((f) => f.slice(SRC.length))).toEqual(['boxes/sqlite.ts']);
  const text = readFileSync(`${SRC}boxes/sqlite.ts`, 'utf8');
  const sites = [...text.matchAll(/\b(\w+)\.(prepare|exec)\(([^)]*)/g)].map(
    (m) => `${m[1]}.${m[2]}(${m[3]}`,
  );
  // The box's one prepare is inside `guarded`, its schema is the tables and their triggers, and the
  // unguarded path is on the handle for the trigger tests, never on the box.
  expect(sites.sort()).toEqual(['db.exec(SCHEMA', 'db.exec(sql', 'db.prepare(sql']);
});

// ── T1: every step through a door keeps the log ────────────────────────────────────────────────

/** True when every record of `before` is in `after`, unchanged. */
const kept = (before: readonly Rec[], after: readonly Rec[]): boolean => {
  const now = new Map(after.map((x) => [x.id, json(x)]));
  return before.every((x) => now.get(x.id) === json(x));
};

/** Records from a small pool of ids with differing bodies, so a draw often names a held id. */
const CONCEPTS = ['election@1', 'registration_request@1', 'vote_block@1', 'vote@1', 'task@1'];
const rec: Gen<Rec> = (rand) => ({
  id: `r${gen.int(0, 9)(rand)}`,
  concept: gen.pick(CONCEPTS)(rand),
  author: gen.pick(['o1', 'v1'])(rand),
  stamp: gen.int(0, 20)(rand),
  entity: 'e1',
  refs:
    gen.int(0, 3)(rand) === 0 ? [{ role: 'supersedes', target: `r${gen.int(0, 9)(rand)}` }] : [],
  body: { n: gen.int(0, 2)(rand) },
});

/** A valid election by o1, under one of a few titles, so draws often name one already held. */
const anElection: Gen<Rec> = (rand) =>
  createElection('o1', gen.int(0, 5)(rand), {
    title: `T${gen.int(0, 3)(rand)}`,
    officers: ['o1'],
    officerNeed: 1,
    tsas: ['v1'],
    tsaNeed: 1,
    keyholders: ['k1', 'k2'],
    keyholderNeed: 2,
    ballots: [{ id: 'b', options: ['x', 'y'] }],
    registrationEnds: 1,
    draftsClose: 2,
    castingOpens: 3,
    castingCloses: 4,
  });

type Step =
  | { readonly op: 'publish'; readonly by: string; readonly r: Rec }
  | { readonly op: 'send'; readonly to: string; readonly r: Rec; readonly sign: boolean }
  | { readonly op: 'settle' };
const step: Gen<Step> = (rand) => {
  const op = gen.pick(['publish', 'publish', 'send', 'settle'] as const)(rand);
  if (op === 'settle') return { op };
  const who = gen.pick(['o1', 'v1'])(rand);
  if (rand() < 0.5) {
    // A valid election, signed by its author: appended where it arrives, so the logs grow.
    const r = anElection(rand);
    return op === 'publish' ? { op, by: 'o1', r } : { op, to: who, r, sign: true };
  }
  return op === 'publish'
    ? { op, by: who, r: rec(rand) }
    : { op, to: who, r: rec(rand), sign: false };
};

const BOXES: readonly (readonly [string, StorageFor])[] = [
  ['in-process', (_party, clock) => memoryStorage(clock)],
  ['SQLite', (_party, clock) => openSqliteStorage(':memory:', clock).box],
];

const snapshot = async (
  box: StorageBox,
): Promise<readonly [readonly Rec[], readonly unknown[]]> => [
  await box.log(),
  await box.quarantined(),
];
const grew = async (
  box: StorageBox,
  was: readonly [readonly Rec[], readonly unknown[]],
): Promise<boolean> => {
  const [log, aside] = await snapshot(box);
  return kept(was[0], log) && json(aside.slice(0, was[1].length)) === json(was[1]);
};

keeps('T1', 'every step through a door keeps every log: L ⊆ next(L)', async () => {
  let appended = 0;
  for (const [name, storage] of BOXES) {
    await forAllAsync(
      `T1: a world's parties on the ${name} box`,
      gen.array(step, 30),
      async (steps) => {
        const w = new World(
          [
            { name: 'o1', role: 'officer' },
            { name: 'v1', role: 'voter' },
          ],
          storage,
        );
        const outsider = w.hub.join('outsider01', () => {});
        for (const s of steps) {
          const was = new Map<string, readonly [readonly Rec[], readonly unknown[]]>();
          for (const p of ['o1', 'v1']) was.set(p, await snapshot(w.party(p).store));
          if (s.op === 'publish') await w.publish(s.by, s.r).catch(() => undefined);
          else if (s.op === 'send')
            await outsider.send(addressOf(s.to), s.sign ? w.sign(s.r.author, s.r) : s.r);
          else await w.settle();
          for (const p of ['o1', 'v1'])
            if (!(await grew(w.party(p).store, was.get(p) ?? [[], []]))) return false;
        }
        appended += (await w.party('o1').store.log()).length;
        return true;
      },
      { seed: 5, runs: 40 },
    );
  }

  // The draws append records, so the law is not kept by refusing everything.
  expect(appended).toBeGreaterThan(40);

  for (const role of ['officer', 'keyholder', 'voter'] as const) {
    await forAllAsync(
      `T1: a ${role} daemon's door on the SQLite box`,
      gen.array(rec, 20),
      async (records) => {
        const db = openSqliteStorage(':memory:', () => 0);
        try {
          const door = arrivalDoor(db.box, CONCEPTS_FOR[role]());
          for (const r of records) {
            const was = await snapshot(db.box);
            await door(r);
            if (!(await grew(db.box, was))) return false;
          }
          return true;
        } finally {
          db.close();
        }
      },
      { seed: 6, runs: 30 },
    );
  }

  const election: ElectionBody = {
    title: 'Pen only',
    officers: ['o1'],
    officerNeed: 1,
    tsas: ['t1'],
    tsaNeed: 1,
    keyholders: ['k1', 'k2'],
    keyholderNeed: 2,
    ballots: [{ id: 'chair', options: ['asha', 'bimal'] }],
    registrationEnds: 10,
    draftsClose: 20,
    castingOpens: 21,
    castingCloses: 30,
  };
  const eid = createElection('o1', 1, election).id;
  await forAllAsync(
    "T1: a voter's devices, drafting and syncing",
    gen.array(
      (rand) => ({
        phone: rand() < 0.5,
        sync: rand() < 0.25,
        choice: gen.pick(['asha', 'bimal'])(rand),
      }),
      20,
    ),
    async (steps) => {
      const phone = new VoterDevice('v1', election, eid);
      const laptop = new VoterDevice('v1', election, eid);
      let at = 11;
      for (const s of steps) {
        const before = [phone.drafts(), laptop.drafts()] as const;
        if (s.sync) phone.syncWith(laptop);
        else (s.phone ? phone : laptop).draft('chair', s.choice, at++);
        if (!kept(before[0], phone.drafts()) || !kept(before[1], laptop.drafts())) return false;
      }
      return true;
    },
    { seed: 7, runs: 40 },
  );
});
