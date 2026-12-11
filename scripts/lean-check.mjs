#!/usr/bin/env node
/**
 * `npm run vt:lean` (plan P.1 and P.2): every Lean model in `docs/spec/lean/` compiles, with
 * warnings as errors, on the toolchain `spec/lean-toolchain` pins. A `sorry` is a warning, so a law
 * left unproved fails the check. An `axiom` declaration draws no warning, so the check refuses one
 * in the text: a law here rests only on Lean's own axioms.
 *
 * The toolchain comes from `elan` (https://lean-lang.org), looked for on the PATH and then where its
 * installer puts it. The models import nothing, so no `lake` project is needed.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative, resolve } from 'node:path';

const vt = resolve(import.meta.dirname, '..');
const root = resolve(vt, '..', '..');
const models = join(vt, 'docs', 'spec', 'lean');
const toolchain = readFileSync(join(root, 'spec', 'lean-toolchain'), 'utf8').trim();

function elan() {
  const found = spawnSync('which', ['elan'], { encoding: 'utf8' });
  if (found.status === 0) return found.stdout.trim();
  const fallback = join(homedir(), '.elan', 'bin', 'elan');
  if (existsSync(fallback)) return fallback;
  console.error('vt:lean needs `elan` (https://lean-lang.org), which installs the pinned Lean.');
  process.exit(1);
}

const files = readdirSync(models)
  .filter((f) => f.endsWith('.lean'))
  .sort();
if (files.length === 0) {
  console.error(`vt:lean: no models in ${relative(root, models)}`);
  process.exit(1);
}

const tool = elan();
const problems = [];
for (const f of files) {
  const file = join(models, f);
  const name = relative(root, file);
  // A declared axiom draws no warning, so the text is read for one.
  if (/^\s*(private\s+)?axiom\s/m.test(readFileSync(file, 'utf8'))) {
    problems.push(`${name} declares an axiom`);
  }
  const run = spawnSync(tool, ['run', toolchain, 'lean', '-DwarningAsError=true', file], {
    encoding: 'utf8',
  });
  const said = `${run.stdout ?? ''}${run.stderr ?? ''}`.trim();
  if (run.status !== 0 || said !== '') {
    problems.push(`${name} does not compile clean on ${toolchain}:\n${said}`);
  }
}

if (problems.length > 0) {
  console.error(`vt:lean:\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
console.log(
  `vt:lean: ${files.length === 1 ? '1 model compiles' : `${files.length} models compile`} on ${toolchain} ` +
    'with no sorry, no warning and no axiom of their own.',
);
