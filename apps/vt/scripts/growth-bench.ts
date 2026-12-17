/**
 * How the in-process full election grows with the voter count:
 * `npm run growth-bench -w vt -- 3 16 32 64 128 256 [--stack bridge]`.
 *
 * It widens `scenarios/full-election.json` to N voters, keeps the election setup and key
 * ceremony as written there, and runs every verb through `World`, so what it measures is the
 * script runner, the doors, storage and signs with no processes and no network waits. It is a
 * benchmark script, not a test. Run it on an idle machine.
 *
 * @module
 */

import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';

import { lazyBridgeStorage } from '../src/bridge/stacks';
import { run, type Script, type Step } from '../src/script/script';
import { World } from '../src/world';

const base = JSON.parse(
  readFileSync(new URL('../scenarios/full-election.json', import.meta.url), 'utf8'),
) as Script;
const BASE_VOTERS = new Set(['va', 'vb', 'vc', 'vd']);
const isBaseVoter = (step: Step): boolean => BASE_VOTERS.has(step.as);

function widened(n: number): Script {
  const voters = Array.from({ length: n }, (_, i) => `v${i + 1}`);
  const parties: Script['parties'] = [
    ...base.parties.filter((p) => !BASE_VOTERS.has(p.name)),
    ...voters.map((name) => ({ name, role: 'voter' as const })),
  ];
  const steps: Step[] = [];
  // Setup and the key ceremony, then one registration and two officer approvals per voter.
  steps.push(...base.steps.slice(0, 20));
  for (const v of voters) steps.push({ at: 2, as: v, verb: 'register', args: { election: '$e.election' } });
  steps.push({ at: 3, as: 'o1', verb: 'tasks', args: { election: '$e.election' } });
  for (const v of voters) {
    steps.push({ at: 4, as: 'o1', verb: 'approve', args: { election: '$e.election', voter: v } });
    steps.push({ at: 4, as: 'o2', verb: 'approve', args: { election: '$e.election', voter: v } });
  }
  for (const v of voters)
    steps.push({ at: 5, as: v, verb: 'read-decision', args: { election: '$e.election' } });
  for (const o of ['o1', 'o2'])
    steps.push({ at: 10, as: o, verb: 'roll-final', args: { election: '$e.election' } });
  voters.forEach((v, i) => {
    steps.push({
      at: 11,
      as: v,
      verb: 'cast',
      args: { election: '$e.election', ballot: 'chair', choice: i % 2 ? 'bimal' : 'asha' },
    });
  });
  steps.push({ at: 20, as: 't1', verb: 'stamp', args: { election: '$e.election', event: 'drafts_close' } });
  steps.push({ at: 20, as: 't2', verb: 'stamp', args: { election: '$e.election', event: 'drafts_close' } });
  steps.push({ at: 20, as: 'k3', verb: 'release', args: { election: '$e.election' } });
  for (const v of voters)
    steps.push({ at: 21, as: v, verb: 'send', args: { election: '$e.election', ballot: 'chair' } });
  steps.push({ at: 23, as: voters[0]!, verb: 'receipt', args: { election: '$e.election', ballot: 'chair' } });
  steps.push({ at: 24, as: 'o1', verb: 'tally', args: { election: '$e.election' } });
  for (const t of ['t1', 't2'])
    steps.push({ at: 30, as: t, verb: 'stamp', args: { election: '$e.election', event: 'polls_closed' } });
  for (const k of ['k1', 'k2'])
    steps.push({ at: 30, as: k, verb: 'release', args: { election: '$e.election' } });
  steps.push({ at: 31, as: 'o1', verb: 'tally', args: { election: '$e.election' } });
  steps.push({ at: 31, as: 'o1', verb: 'publish', args: { election: '$e.election' } });
  steps.push({ at: 31, as: voters[0]!, verb: 'results', args: { election: '$e.election' } });
  steps.push({ at: 32, as: 'o3', verb: 'publish', args: { election: '$e.election' } });
  steps.push({ at: 32, as: voters[0]!, verb: 'results', args: { election: '$e.election' } });
  steps.push({ at: 33, as: 'o2', verb: 'anchor', args: { election: '$e.election', store: 'test-store' } });
  steps.push({
    at: 33,
    as: 'o1',
    verb: 'certify-election',
    args: { election: '$e.election', outcome: 'positive', statement: 'counted as published' },
  });
  steps.push({ at: 33, as: 'o3', verb: 'certifications', args: { election: '$e.election' } });
  steps.push({
    at: 34,
    as: 'o2',
    verb: 'certify-election',
    args: { election: '$e.election', outcome: 'positive', statement: 'counted as published' },
  });
  steps.push({ at: 34, as: 'o3', verb: 'certifications', args: { election: '$e.election' } });
  return { parties, steps };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const at = args.indexOf('--stack');
  const stack = at >= 0 ? args.splice(at, 2)[1] : 'cosys';
  if (stack !== 'cosys' && stack !== 'bridge') throw new Error(`bad stack: ${String(stack)}`);
  const sizes = args.map(Number);
  for (const n of sizes) {
    if (!Number.isInteger(n) || n < 1) throw new Error(`bad voter count: ${String(n)}`);
    const script = widened(n);
    // The bridge stack keeps each party's records in Quereus; the default holds them in memory.
    const w =
      stack === 'bridge'
        ? new World(script.parties, (_party, clock) => lazyBridgeStorage(clock))
        : new World(script.parties);
    const began = performance.now();
    const outcomes = await run(script, w);
    const seconds = (performance.now() - began) / 1000;
    const refused = outcomes.filter((o) => 'refused' in o).length;
    console.log(
      `${stack} ${String(n).padStart(4)} voters, ${String(script.steps.length).padStart(4)} steps: ` +
        `${seconds.toFixed(2)} s, ${refused} refused (the expected release probe)`,
    );
  }
}

await main();
