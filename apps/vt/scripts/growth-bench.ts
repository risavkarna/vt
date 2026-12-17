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

import { performance } from 'node:perf_hooks';

import { lazyBridgeStorage } from '../src/bridge/stacks';
import { run } from '../src/script/script';
import { widened } from '../src/script/widen';
import { World } from '../src/world';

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
