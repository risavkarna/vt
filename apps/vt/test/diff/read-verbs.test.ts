/**
 * The differential runner on the read verbs (plan 0.3; ADR-0009; law C3 across implementations).
 *
 * Each seed makes one script. By default vt runs it and is compared, call by call, with upstream's
 * answers recorded in `test/upstream/read-verbs.json`, so the pre-push run needs no upstream build.
 * With `VT_DIFF_LIVE=1` and `VT_UPSTREAM=<built clone>` upstream runs live beside vt
 * (`npm run diff:live -w vt`), and `VT_DIFF_RECORD=1` rewrites the transcript
 * (`npm run diff:record -w vt`). A recorded script that no longer matches its seed (a verb was
 * built, the generator changed) fails until it is recorded again.
 *
 * A failure names the seed and prints the shortest failing prefix of the script.
 */

import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';

import { jsonEquals } from '@cosys/meta';
import { afterAll, expect, test } from 'vitest';

import { builtVerbs, scriptVerbs } from '../support/catalogue';
import { describeRecorded, sayWhySkipped } from '../support/recording';
import { Ids, NORMALISER, lines, normaliseLine, type Outcome } from './normalise';
import { FIXED, makeScript, scriptHash, type Step } from './script';
import { TRANSCRIPT_PATH, type Transcript } from './transcript';
import { cosys, readTranscript, runScript, upstream, type Raw } from './sides';

/**
 * Seed 0 is the officer's happy path (`FLOW` in `script.ts`) and seed 7 the administration tour;
 * the rest draw scripts.
 */
export const SEEDS = [0, 1, 2, 3, 4, 5, 6, 7];
const LIVE = process.env.VT_DIFF_LIVE === '1';
const RECORD = process.env.VT_DIFF_RECORD === '1';
/**
 * With `VT_DIFF_CHANGED=1`, a live run asks upstream only for the scripts whose steps differ from
 * the recording, and keeps the recorded answers of the rest. Record in full after a change to the
 * normaliser or to upstream, since kept answers are not normalised again.
 */
const CHANGED_ONLY = process.env.VT_DIFF_CHANGED === '1';
const PATH = TRANSCRIPT_PATH;

/** The commit a clone is at, and whether it has changes to files it tracks. */
function cloneOf(root: string): { readonly commit: string; readonly dirty: boolean } {
  const git = (args: string[]): string =>
    execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
  return {
    commit: git(['rev-parse', 'HEAD']),
    dirty: git(['status', '--porcelain', '--untracked-files=no']) !== '',
  };
}

/** Refuses a clone that is not the one the answers were recorded at, and any edit to it. */
function assertClone(root: string, recorded: string | null): string {
  const { commit, dirty } = cloneOf(root);
  if (dirty)
    throw new Error(
      `the upstream clone at ${root} has uncommitted changes: record answers only from a clean clone`,
    );
  if (recorded !== null && recorded !== commit)
    throw new Error(
      `the upstream clone is at ${commit.slice(0, 7)}, the recording at ${recorded.slice(0, 7)}: ` +
        `check out the recorded commit, or record again with VT_DIFF_RECORD=1`,
    );
  return commit;
}

/** The verbs any role has built: what a script may call. */
export const verbsInScripts = scriptVerbs;

function normaliseAll(raws: readonly Raw[]): Outcome[] {
  const ids = new Ids();
  const built = (role: Parameters<typeof builtVerbs>[0]): string[] => builtVerbs(role);
  return raws.map((r) => ({
    exit: r.exit,
    out: lines(r.out).map((l) => normaliseLine(l, ids, built)),
    err: lines(r.err).map((l) => normaliseLine(l, ids, built)),
  }));
}

/** Compares after every call; throws with the seed and the shortest failing prefix. */
/**
 * vt's answer without the fields it adds to upstream's (deviation X14): `counted` beside a ballot's
 * `sent`. Only vt's side is touched, and only where the field sits, so no recorded answer changes.
 */
function withoutAdded(o: Outcome | undefined): unknown {
  return JSON.parse(JSON.stringify(o ?? null), (_k, v: unknown) => {
    if (typeof v !== 'object' || v === null || !('counted' in v) || !('phase' in v)) return v;
    const { counted: _, ...rest } = v;
    return rest;
  }) as unknown;
}

function related(
  seed: number | string,
  script: readonly Step[],
  u: readonly Outcome[],
  c: readonly Outcome[],
): void {
  for (let i = 0; i < script.length; i++) {
    if (jsonEquals(u[i], withoutAdded(c[i]))) continue;
    const prefix = script
      .slice(0, i + 1)
      .map(
        (s, n) =>
          `  ${n}: ${s.kind === 'start' ? `start ${s.label}` : s.kind === 'pause' ? `pause ${s.ms} ms` : `${s.role} ${s.verb} @${s.label} ${s.flags.join(' ')}`}`,
      )
      .join('\n');
    throw new Error(
      `seed ${seed}: step ${i} differs\n${prefix}\nupstream: ${JSON.stringify(u[i])}\nvt:       ${JSON.stringify(c[i])}`,
    );
  }
}

const recorded = readTranscript<Transcript>(PATH);
const fresh: Transcript['runs'] = [];
const freshFixed: NonNullable<Transcript['fixed']> = [];
/** The commit this live run read, once: every script must read the same one. */
let liveCommit: string | null = null;

/** Runs one script on both sides, or on vt against the recording, and relates them. */
async function check(
  name: number | string,
  script: readonly Step[],
  party: string,
  run:
    | {
        readonly script: readonly Step[];
        readonly scriptHash: string;
        readonly outcomes: readonly Outcome[];
      }
    | undefined,
  keep: (outcomes: readonly Outcome[], hash: string) => void,
): Promise<void> {
  const hash = scriptHash(script);
  let want: readonly Outcome[];
  if (LIVE) {
    const root = process.env.VT_UPSTREAM;
    if (!root)
      throw new Error('VT_DIFF_LIVE needs VT_UPSTREAM, the path to a built upstream clone');
    const commit = assertClone(root, RECORD ? null : (recorded?.upstreamCommit ?? null));
    liveCommit ??= commit;
    if (liveCommit !== commit)
      throw new Error(`the upstream clone moved from ${liveCommit} to ${commit} during the run`);
    want =
      CHANGED_ONLY && run !== undefined && jsonEquals(run.script, script)
        ? run.outcomes
        : normaliseAll(await runScript(upstream(root), script, party));
    keep(want, hash);
  } else {
    if (!run)
      throw new Error(`no recorded upstream run for ${name}: run npm run diff:record -w vt`);
    if (recorded?.normaliser !== NORMALISER)
      throw new Error(
        `the answers for ${name} were normalised by version ${String(recorded?.normaliser)}, ` +
          `today's normaliser is ${NORMALISER}: record again with npm run diff:record -w vt`,
      );
    if (run.scriptHash !== hash)
      throw new Error(
        `the recorded answers for ${name} belong to another script (${run.scriptHash}, ` +
          `today ${hash}): record again with npm run diff:record -w vt`,
      );
    expect(run.script, 'the recorded script no longer matches: record again').toEqual(script);
    want = run.outcomes;
  }
  related(name, script, want, normaliseAll(await runScript(cosys, script, party)));
}

sayWhySkipped('the differential run against upstream/read-verbs.json');

describeRecorded('differential: vt answers the read verbs as upstream vt does', () => {
  for (const seed of SEEDS) {
    test(`seed ${seed}`, { timeout: LIVE ? 900_000 : 120_000 }, async () => {
      const script = makeScript(seed, verbsInScripts());
      await check(
        seed,
        script,
        `cosys-diff-${seed}`,
        recorded?.runs.find((r) => r.seed === seed),
        (outcomes, scriptHash) => fresh.push({ seed, script, scriptHash, outcomes }),
      );
    });
  }

  for (const [name, script] of Object.entries(FIXED)) {
    // The release and pooled scripts wait on their elections' clocks (up to 11 minutes) on each side.
    test(
      `script ${name}`,
      { timeout: LIVE ? 2_400_000 : name === 'release' || name === 'pooled' ? 1_200_000 : 120_000 },
      async () => {
        await check(
          name,
          script,
          `cosys-diff-${name}`,
          recorded?.fixed?.find((r) => r.name === name),
          (outcomes, scriptHash) => freshFixed.push({ name, script, scriptHash, outcomes }),
        );
      },
    );
  }

  // Read from the recording, so a live run that is recording a new one skips it.
  test.skipIf(LIVE)(
    'the recorded scripts reach the answer of every built verb, not only its refusals',
    () => {
      const answered = new Set<string>();
      for (const run of [...(recorded?.runs ?? []), ...(recorded?.fixed ?? [])])
        run.script.forEach((s, i) => {
          if (s.kind === 'call' && run.outcomes[i]?.exit === 0) answered.add(s.verb);
        });
      expect([...answered].sort()).toEqual(verbsInScripts().concat('verbs').sort());
    },
  );

  afterAll(() => {
    if (!RECORD || fresh.length !== SEEDS.length) return;
    if (freshFixed.length !== Object.keys(FIXED).length) return;
    const commit = liveCommit ?? recorded?.upstreamCommit ?? '';
    const t: Transcript = {
      upstream: `gotchoices/votetorrent feat/VoterConnectNetwork ${commit.slice(0, 7)}`,
      upstreamCommit: commit,
      normaliser: NORMALISER,
      note: 'Upstream vt answers, normalised as in test/diff/normalise.ts. Recorded by npm run diff:record -w vt.',
      runs: fresh.sort((a, b) => a.seed - b.seed),
      fixed: freshFixed.sort((a, b) => (a.name < b.name ? -1 : 1)),
    };
    writeFileSync(PATH, `${JSON.stringify(t, null, 1)}\n`);
  });
});
