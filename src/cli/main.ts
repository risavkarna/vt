#!/usr/bin/env node
/**
 * The `vt` command line. For now it runs scripts against a world in one process:
 *
 *   vt run <script.json> [--store <dir>]   one JSON line per step: its answer or why it was refused
 *   vt <role> verbs                        `{ role, verbs }`, as upstream's built-in listing
 *   vt diff read-verbs --upstream <vt.js> --relay <relay.env> --state <dir>
 *                                          plan 0.3's first pass against upstream's built clone
 *
 * Exit codes are upstream's: 0 PASS, 1 FAIL (a step was refused), 2 usage, 3 unreachable.
 *
 * With `--store <dir>` each party keeps its records in `<dir>/<party>.db`, a SQLite storage box;
 * without it, in memory. Daemons with state directories, as upstream `vt` runs them, come with the
 * iroh courier box (plan 7.2).
 *
 * @module
 */

import { mkdirSync, readFileSync } from 'node:fs';
import { basename, isAbsolute, join } from 'node:path';
import { parseArgs } from 'node:util';

import { SqliteStorageBox } from '../boxes/sqlite';
import { readVerbs } from '../diff/run';
import { Upstream } from '../diff/upstream';
import { summarise } from '../diff/verbs';
import { World } from '../world';

import { run, type Script } from './script';
import { verbList } from './verbs';

const EXIT = { ok: 0, fail: 1, usage: 2, unreachable: 3 } as const;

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
    return outcomes.some((o) => 'refused' in o) ? EXIT.fail : EXIT.ok;
  }
  if ((first === 'officer' || first === 'voter' || first === 'tsa') && second === 'verbs') {
    process.stdout.write(`${JSON.stringify({ role: first, verbs: verbList(first) })}\n`);
    return EXIT.ok;
  }
  if (first === 'diff' && second === 'read-verbs') {
    const { values } = parseArgs({
      args: argv.slice(2),
      options: {
        upstream: { type: 'string' },
        relay: { type: 'string' },
        state: { type: 'string' },
      },
    });
    const { upstream, relay, state } = values;
    if (!upstream || !relay || !state || !isAbsolute(relay) || !isAbsolute(state)) {
      process.stderr.write(
        'usage: vt diff read-verbs --upstream <vt.js> --relay <abs relay.env> --state <abs dir>\n',
      );
      return EXIT.usage;
    }
    const got = await readVerbs(new Upstream(upstream, relay, state, basename(state)));
    process.stdout.write(`${JSON.stringify(got)}\n`);
    process.stderr.write(`${summarise(got.report)}\n`);
    return got.report.some((r) => r.unregistered.length > 0) ? EXIT.fail : EXIT.ok;
  }
  process.stderr.write(
    'usage: vt run <script.json> [--store <dir>] | vt <officer|voter|tsa> verbs | vt diff read-verbs ...\n',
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
