#!/usr/bin/env node
/**
 * `npm run vt:lean` (plan P.1 and P.2): every Lean model in `docs/spec/lean/` compiles, with
 * warnings as errors, on the toolchain `spec/lean-toolchain` pins. A `sorry` is a warning, so a law
 * left unproved fails the check.
 *
 * Then each model is compiled again with a probe after it, which asks Lean, as `#print axioms`
 * does, what every declaration of the model rests on. A law here rests only on Lean's own axioms,
 * `propext`, `Classical.choice` and `Quot.sound`. Anything else fails the check: an axiom the model
 * declares, in any form (`@[simp] axiom`, `protected axiom`, `noncomputable axiom` or `unsafe axiom`),
 * `sorryAx`, and `Lean.ofReduceBool`, which `native_decide` rests on. `implemented_by` and `extern`
 * change what code runs without the kernel seeing it, so the text is refused for either.
 *
 * The toolchain comes from `elan` (https://lean-lang.org), looked for on the PATH and then where its
 * installer puts it. The models import nothing, so no `lake` project is needed; the probe imports
 * `Lean` to read the environment.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';

const vt = resolve(import.meta.dirname, '..');
const root = resolve(vt, '..', '..');
const models = join(vt, 'docs', 'spec', 'lean');
const toolchain = readFileSync(join(root, 'spec', 'lean-toolchain'), 'utf8').trim();

/** Lean's own axioms: the only ones a law here may rest on. */
export const ALLOWED = ['propext', 'Classical.choice', 'Quot.sound'];

/**
 * The probe: for every declaration the model itself makes, one line naming it and the axioms it
 * rests on, and one line for each axiom it declares.
 */
export const PROBE = `
open Lean Elab Command in
#eval show CommandElabM Unit from do
  let env ← getEnv
  for (n, info) in env.constants.map₂.toList do
    if n.isInternal then continue
    match info with
    | .axiomInfo _ => logInfo m!"vt-lean-declares-axiom {n}"
    | _ =>
      let axs ← liftCoreM (collectAxioms n)
      logInfo m!"vt-lean-rests-on {n} {axs.toList}"
`;

/** What the probe's output says is wrong, one line each. */
export function axiomProblems(said) {
  const problems = [];
  let seen = 0;
  for (const line of said.split('\n')) {
    const declared = /vt-lean-declares-axiom (\S+)/.exec(line);
    if (declared) {
      seen++;
      problems.push(`declares the axiom ${declared[1]}`);
    }
    const rests = /vt-lean-rests-on (\S+) \[(.*)\]/.exec(line);
    if (!rests) continue;
    seen++;
    const axioms = rests[2]
      .split(',')
      .map((a) => a.trim())
      .filter((a) => a !== '');
    const others = axioms.filter((a) => !ALLOWED.includes(a));
    if (others.length > 0) problems.push(`${rests[1]} rests on ${others.join(', ')}`);
  }
  if (seen === 0) problems.push('the axiom probe printed nothing');
  return problems;
}

/** Attributes that let code run that the kernel never checked. */
export const REFUSED_TEXT = /@\[[^\]]*\b(implemented_by|extern)\b/;

function elan() {
  const found = spawnSync('which', ['elan'], { encoding: 'utf8' });
  if (found.status === 0) return found.stdout.trim();
  const fallback = join(homedir(), '.elan', 'bin', 'elan');
  if (existsSync(fallback)) return fallback;
  console.error('vt:lean needs `elan` (https://lean-lang.org), which installs the pinned Lean.');
  process.exit(1);
}

function main() {
  const files = readdirSync(models)
    .filter((f) => f.endsWith('.lean'))
    .sort();
  if (files.length === 0) {
    console.error(`vt:lean: no models in ${relative(root, models)}`);
    process.exit(1);
  }

  const tool = elan();
  const lean = (path, ...flags) => {
    const run = spawnSync(tool, ['run', toolchain, 'lean', ...flags, path], { encoding: 'utf8' });
    return { status: run.status, said: `${run.stdout ?? ''}${run.stderr ?? ''}`.trim() };
  };
  const scratch = mkdtempSync(join(tmpdir(), 'vt-lean-'));
  const problems = [];
  try {
    for (const f of files) {
      const file = join(models, f);
      const name = relative(root, file);
      const text = readFileSync(file, 'utf8');
      if (REFUSED_TEXT.test(text)) problems.push(`${name} uses implemented_by or extern`);
      const clean = lean(file, '-DwarningAsError=true');
      if (clean.status !== 0 || clean.said !== '') {
        problems.push(`${name} does not compile clean on ${toolchain}:\n${clean.said}`);
        continue;
      }
      const probe = join(scratch, f);
      writeFileSync(probe, `import Lean\n${text}\n${PROBE}`);
      const probed = lean(probe);
      if (probed.status !== 0) {
        problems.push(`${name}: the axiom probe does not run:\n${probed.said}`);
        continue;
      }
      for (const p of axiomProblems(probed.said)) problems.push(`${name} ${p}`);
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }

  if (problems.length > 0) {
    console.error(`vt:lean:\n  ${problems.join('\n  ')}`);
    process.exit(1);
  }
  console.log(
    `vt:lean: ${files.length === 1 ? '1 model compiles' : `${files.length} models compile`} on ${toolchain} ` +
      `with no sorry and no warning, and every declaration rests only on ${ALLOWED.join(', ')}.`,
  );
}

if (import.meta.url === `file://${process.argv[1]}`) main();
