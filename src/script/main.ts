#!/usr/bin/env node
/**
 * The script runner's command line: runs a script against an in-process world and prints one JSON
 * line per step, its answer or why it was refused.
 *
 *   npm run script -w vt -- <script.json> [--store <dir>]
 *
 * With `--store <dir>` each party keeps its records in `<dir>/<party>.db`, a SQLite storage box;
 * without it, in memory. This is not the `vt` command line (`src/bin/vt.ts`), whose daemons answer
 * upstream's verbs and are what the differential runner compares (ADR-0009). The world's verbs run
 * whole elections in one process while the engines are built behind the daemons.
 *
 * Exit codes are upstream's: 0 when every step answered, 1 when a step was refused, 2 for usage.
 *
 * @module
 */

import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { openSqliteStorage, type SqliteStorage } from '../boxes/sqlite';
import { World } from '../world';

import { run, type Script } from './script';

const EXIT = { ok: 0, fail: 1, usage: 2 } as const;

async function main(argv: readonly string[]): Promise<number> {
  const [file, flag, dir] = argv;
  if (!file || argv.length > 3 || (flag !== undefined && (flag !== '--store' || !dir))) {
    process.stderr.write('usage: npm run script -w vt -- <script.json> [--store <dir>]\n');
    return EXIT.usage;
  }
  const script = JSON.parse(readFileSync(file, 'utf8')) as Script;
  const opened: SqliteStorage[] = [];
  if (dir) mkdirSync(dir, { recursive: true });
  const world = dir
    ? new World(script.parties, (party, clock) => {
        const db = openSqliteStorage(join(dir, `${party}.db`), clock);
        opened.push(db);
        return db.box;
      })
    : new World(script.parties);
  try {
    const outcomes = await run(script, world);
    for (const o of outcomes) process.stdout.write(`${JSON.stringify(o)}\n`);
    return outcomes.some((o) => 'refused' in o) ? EXIT.fail : EXIT.ok;
  } finally {
    for (const db of opened) db.close();
  }
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err: unknown) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  },
);
