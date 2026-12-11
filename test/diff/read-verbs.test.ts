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

import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { jsonEquals } from '@cosys/meta';
import { afterAll, describe, expect, test } from 'vitest';

import { builtVerbs } from '../support/catalogue';
import { Ids, lines, normaliseLine, type Outcome } from './normalise';
import { makeScript, type Step } from './script';
import { cosys, readTranscript, runScript, upstream, type Raw } from './sides';

/**
 * Seed 0 is the officer's happy path (`FLOW` in `script.ts`) and seed 7 the administration tour;
 * the rest draw scripts.
 */
export const SEEDS = [0, 1, 2, 3, 4, 5, 6, 7];
const LIVE = process.env.VT_DIFF_LIVE === '1';
const RECORD = process.env.VT_DIFF_RECORD === '1';
const PATH = fileURLToPath(new URL('../upstream/read-verbs.json', import.meta.url));

export interface Transcript {
  readonly upstream: string;
  readonly note: string;
  readonly runs: {
    readonly seed: number;
    readonly script: readonly Step[];
    readonly outcomes: readonly Outcome[];
  }[];
}

/** The verbs any role has built: what a script may call. */
export const verbsInScripts = (): string[] =>
  [...new Set((['officer', 'keyholder', 'voter'] as const).flatMap((r) => builtVerbs(r)))].sort();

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
function related(
  seed: number,
  script: readonly Step[],
  u: readonly Outcome[],
  c: readonly Outcome[],
): void {
  for (let i = 0; i < script.length; i++) {
    if (jsonEquals(u[i], c[i])) continue;
    const prefix = script
      .slice(0, i + 1)
      .map(
        (s, n) =>
          `  ${n}: ${s.kind === 'start' ? `start ${s.label}` : `${s.role} ${s.verb} @${s.label} ${s.flags.join(' ')}`}`,
      )
      .join('\n');
    throw new Error(
      `seed ${seed}: step ${i} differs\n${prefix}\nupstream: ${JSON.stringify(u[i])}\nvt:       ${JSON.stringify(c[i])}`,
    );
  }
}

const recorded = readTranscript<Transcript>(PATH);
const fresh: Transcript['runs'] = [];

describe('differential: vt answers the read verbs as upstream vt does', () => {
  for (const seed of SEEDS) {
    test(`seed ${seed}`, { timeout: LIVE ? 900_000 : 120_000 }, async () => {
      const script = makeScript(seed, verbsInScripts());
      const party = `cosys-diff-${seed}`;
      let want: readonly Outcome[];
      if (LIVE) {
        const root = process.env.VT_UPSTREAM;
        if (!root)
          throw new Error('VT_DIFF_LIVE needs VT_UPSTREAM, the path to a built upstream clone');
        want = normaliseAll(await runScript(upstream(root), script, party));
        fresh.push({ seed, script, outcomes: want });
      } else {
        const run = recorded?.runs.find((r) => r.seed === seed);
        if (!run)
          throw new Error(
            `no recorded upstream run for seed ${seed}: run npm run diff:record -w vt`,
          );
        expect(run.script, 'the recorded script no longer matches its seed: record again').toEqual(
          script,
        );
        want = run.outcomes;
      }
      related(seed, script, want, normaliseAll(await runScript(cosys, script, party)));
    });
  }

  // Read from the recording, so a live run that is recording a new one skips it.
  test.skipIf(LIVE)(
    'the recorded scripts reach the answer of every built verb, not only its refusals',
    () => {
      const answered = new Set<string>();
      for (const run of recorded?.runs ?? [])
        run.script.forEach((s, i) => {
          if (s.kind === 'call' && run.outcomes[i]?.exit === 0) answered.add(s.verb);
        });
      expect([...answered].sort()).toEqual(verbsInScripts().concat('verbs').sort());
    },
  );

  afterAll(() => {
    if (!RECORD || fresh.length !== SEEDS.length) return;
    const t: Transcript = {
      upstream: 'gotchoices/votetorrent feat/VoterConnectNetwork a8b3835',
      note: 'Upstream vt answers, normalised as in test/diff/normalise.ts. Recorded by npm run diff:record -w vt.',
      runs: fresh.sort((a, b) => a.seed - b.seed),
    };
    writeFileSync(PATH, `${JSON.stringify(t, null, 1)}\n`);
  });
});
