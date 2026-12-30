#!/usr/bin/env node
/**
 * `npm run vt:spock`: the behaviour models in `spec/spock/` against themselves and against the code.
 *
 * - Every model gives the answer it declares. A model that is meant to fail and passes fails here.
 * - Runs of vt's own code (`scripts/spock-traces.ts`) are behaviours of their models, step by step.
 * - A run with one line altered is refused, so the replay can fail.
 *
 * Spock (https://github.com/leostera/spock) is a tool on the machine, as Lean is, not a dependency of
 * vt: `SPOCK` names it, or it is looked for on the PATH. `spec/spock/spock-version` pins its version.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const vt = resolve(import.meta.dirname, '..');
const spec = join(vt, 'spec');
const models = join(spec, 'spock');
const pinned = readFileSync(join(models, 'spock-version'), 'utf8').trim();
const spock = process.env.SPOCK ?? 'spock';

const fail = (why) => {
  console.error(`vt-spock: ${why}`);
  process.exit(1);
};
const run = (command, args) => {
  const r = spawnSync(command, args, { cwd: vt, encoding: 'utf8', maxBuffer: 1 << 28 });
  return { ok: r.status === 0, status: r.status, said: `${r.stdout ?? ''}${r.stderr ?? ''}` };
};

const version = run(spock, ['--version']).said.trim();
if (version !== `spock ${pinned}`)
  fail(`spock ${pinned} is needed (npm install -g spock-cli@${pinned}), found: ${version || 'none'}`);

const shape = run(spock, ['fmt', '--check', models]);
if (!shape.ok) fail(`a model is not formatted:\n${shape.said}`);

// Unreduced and uncached, so the counts are the whole state space of each model.
const checked = run(spock, ['check', models, '--root', spec, '--exact', '--no-cache']);
if (!checked.ok) fail(`a model does not give the answer it declares:\n${checked.said}`);

const RUNS = [
  ['door', 'set_table.spock', 'vt_records'],
  ['counting', 'counting.spock', 'two_of_three'],
  ['seals', 'result_seal.spock', 'signs_again_steps'],
];
const replay = (file, model, traces) =>
  run(spock, [
    'trace',
    join(models, file),
    ...traces,
    ...['--model', model, '--root', spec, '--require-all-actions'],
  ]);

const dir = mkdtempSync(join(tmpdir(), 'vt-spock-'));
try {
  const made = run('npx', ['tsx', 'scripts/spock-traces.ts', dir]);
  if (!made.ok) fail(`the code's runs were not recorded:\n${made.said}`);
  for (const [name, file, model] of RUNS) {
    const traces = readdirSync(dir)
      .filter((f) => f.startsWith(`${name}-`))
      .map((f) => join(dir, f));
    if (traces.length === 0) fail(`no run of ${name} was recorded`);
    const r = replay(file, model, traces);
    if (!r.ok) fail(`a run of ${name} is not a behaviour of ${model}:\n${r.said}`);

    // The last step's state is put back to the first's: records held would have been lost.
    const lines = readFileSync(traces[0], 'utf8').trimEnd().split('\n');
    const last = { ...JSON.parse(lines.at(-1)), state: JSON.parse(lines[0]).state };
    const altered = join(dir, `altered-${name}.jsonl`);
    writeFileSync(altered, [...lines.slice(0, -1), JSON.stringify(last)].join('\n') + '\n');
    // 14 is Spock's answer for a run that leaves the model; anything else is another fault.
    const refused = replay(file, model, [altered]);
    if (refused.status !== 14) fail(`an altered run of ${name} was not refused:\n${refused.said}`);
    console.log(`vt-spock: ${traces.length} runs of ${name} follow ${model}`);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log(checked.said.trimEnd().split('\n').at(-1).replace('🖖 ', 'vt-spock: '));
