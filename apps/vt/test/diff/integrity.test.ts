/**
 * The transcript's own invariants (ADR-0009, 2026-12-15), checked on every run: the differential
 * compares answers, and this checks what the answers are answers to.
 *
 * - The recording names the commit it was made at, in full, and the normaliser that wrote it.
 * - Every recorded run names its script's hash, and the script is the one today's code makes for
 *   that seed or that `FIXED` name. "The same seeded script" is then a fact about the file, not a
 *   claim in a document.
 *
 * It runs even when the differential is skipped (`VT_RECORDING_TESTS=skip`, which the pre-push hook
 * sets on a branch that changes nothing vt's answers depend on), because none of it needs upstream:
 * a recording that no longer matches the code is refused before any answer is compared.
 */

import { readFileSync } from 'node:fs';

import { expect, test } from 'vitest';

import { scriptVerbs } from '../support/catalogue';
import { NORMALISER, type Outcome } from './normalise';
import { FIXED, makeScript, scriptHash } from './script';
import { TRANSCRIPT_PATH, type Transcript } from './transcript';

const text = readFileSync(TRANSCRIPT_PATH, 'utf8');
const transcript = JSON.parse(text) as Transcript;

test('the recording names the commit it was made at, in full', () => {
  expect(transcript.upstreamCommit).toMatch(/^[0-9a-f]{40}$/);
  expect(transcript.upstream).toContain(transcript.upstreamCommit.slice(0, 7));
});

test('the recording was normalised by the normaliser in the tree', () => {
  expect(transcript.normaliser).toBe(NORMALISER);
});

test('every seed the runner draws is recorded once, with the script today makes', () => {
  const seeds = transcript.runs.map((r) => r.seed);
  expect(seeds).toEqual([...seeds].sort((a, b) => a - b));
  expect(new Set(seeds).size).toBe(seeds.length);
  for (const seed of seeds) expect(seed).toBeGreaterThanOrEqual(0);
  for (const seed of seeds) {
    const script = makeScript(seed, scriptVerbs());
    const run = transcript.runs.find((r) => r.seed === seed)!;
    expect(run.script, `seed ${seed}`).toEqual(script);
    expect(run.scriptHash, `seed ${seed}`).toBe(scriptHash(script));
  }
});

test('every written-out script is recorded once, with the script today makes', () => {
  const names = Object.keys(FIXED).sort();
  expect((transcript.fixed ?? []).map((r) => r.name).sort()).toEqual(names);
  for (const name of names) {
    const script = FIXED[name]!;
    const run = transcript.fixed!.find((r) => r.name === name)!;
    expect(run.script, `script ${name}`).toEqual(script);
    expect(run.scriptHash, `script ${name}`).toBe(scriptHash(script));
  }
});

test('a recorded script is the argument lists its answers came from', () => {
  const lists = (o: readonly Outcome[]): number => o.length;
  for (const run of [...transcript.runs, ...(transcript.fixed ?? [])]) {
    // One outcome per step: a recording that lost or gained a step names another script.
    expect(lists(run.outcomes)).toBe(run.script.length);
  }
});
