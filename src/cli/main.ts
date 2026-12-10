#!/usr/bin/env node
/**
 * The `vt` command line. For now it runs scripts against an in-process world:
 *
 *   vt run <script.json>     one JSON line per step: its answer or why it was refused
 *   vt <role> verbs          the verbs a role serves (officer, voter, tsa)
 *
 * Daemons with state directories, as upstream `vt` runs them, come with the SQLite storage box
 * (plan track 7).
 *
 * @module
 */

import { readFileSync } from 'node:fs';

import { run, type Script } from './script';
import { verbList } from './verbs';

const EXIT = { ok: 0, usage: 2, refused: 3 } as const;

async function main(argv: readonly string[]): Promise<number> {
  const [first, second] = argv;
  if (first === 'run' && second) {
    const script = JSON.parse(readFileSync(second, 'utf8')) as Script;
    const outcomes = await run(script);
    for (const o of outcomes) process.stdout.write(`${JSON.stringify(o)}\n`);
    return outcomes.some((o) => 'refused' in o) ? EXIT.refused : EXIT.ok;
  }
  if ((first === 'officer' || first === 'voter' || first === 'tsa') && second === 'verbs') {
    process.stdout.write(`${JSON.stringify({ verbs: verbList(first) })}\n`);
    return EXIT.ok;
  }
  process.stderr.write('usage: vt run <script.json> | vt <officer|voter|tsa> verbs\n');
  return EXIT.usage;
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err: unknown) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  },
);
