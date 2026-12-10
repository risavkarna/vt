#!/usr/bin/env node
/**
 * The `vt` command line. For now it runs scripts against a world in one process:
 *
 *   vt run <script.json> [--store <dir>]   one JSON line per step: its answer or why it was refused
 *   vt <role> verbs                        the verbs a role serves (officer, voter, tsa)
 *
 * With `--store <dir>` each party keeps its records in `<dir>/<party>.db`, a SQLite storage box;
 * without it, in memory. Daemons with state directories, as upstream `vt` runs them, come with the
 * iroh courier box (plan 7.2).
 *
 * @module
 */

import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { SqliteStorageBox } from '../boxes/sqlite';
import { World } from '../world';

import { run, type Script } from './script';
import { verbList } from './verbs';

const EXIT = { ok: 0, usage: 2, refused: 3 } as const;

async function main(argv: readonly string[]): Promise<number> {
  const [first, second, flag, dir] = argv;
  if (first === 'run' && second && (flag === undefined || (flag === '--store' && dir))) {
    const script = JSON.parse(readFileSync(second, 'utf8')) as Script;
    if (dir) mkdirSync(dir, { recursive: true });
    const world = dir
      ? new World(script.parties, (a, party) => new SqliteStorageBox(a, join(dir, `${party}.db`)))
      : new World(script.parties);
    const outcomes = await run(script, world);
    for (const o of outcomes) process.stdout.write(`${JSON.stringify(o)}\n`);
    return outcomes.some((o) => 'refused' in o) ? EXIT.refused : EXIT.ok;
  }
  if ((first === 'officer' || first === 'voter' || first === 'tsa') && second === 'verbs') {
    process.stdout.write(`${JSON.stringify({ verbs: verbList(first) })}\n`);
    return EXIT.ok;
  }
  process.stderr.write(
    'usage: vt run <script.json> [--store <dir>] | vt <officer|voter|tsa> verbs\n',
  );
  return EXIT.usage;
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err: unknown) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  },
);
