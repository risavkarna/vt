/**
 * How far the in-process full election goes, and what its memory holds:
 * `node --expose-gc --max-old-space-size=8192 --import tsx scripts/scale-bench.ts 256 512 [--snapshot dir]`.
 *
 * Each size runs `widened(N)` through `World` as `growth-bench.ts` does, then prints the time, the
 * live heap and external memory after a full collection, the resident set, and how many records the stores hold by
 * role. With `--snapshot <dir>` it writes a heap snapshot of the finished world for each size,
 * which `heap-diff.mjs` compares by constructor. A benchmark script, not a test.
 *
 * @module
 */

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { writeHeapSnapshot } from 'node:v8';

import { run } from '../src/script/script';
import { widened } from '../src/script/widen';
import { World } from '../src/world';

const gc = (globalThis as { gc?: () => void }).gc;
const mb = (b: number): string => (b / 2 ** 20).toFixed(0);

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const at = args.indexOf('--snapshot');
  const dir = at >= 0 ? args.splice(at, 2)[1] : undefined;
  if (dir) mkdirSync(dir, { recursive: true });
  for (const n of args.map(Number)) {
    gc?.();
    const live = (): number => {
      const m = process.memoryUsage();
      return m.heapUsed + m.external;
    };
    const base = live();
    const script = widened(n);
    const w = new World(script.parties);
    const began = performance.now();
    const outcomes = await run(script, w);
    const seconds = (performance.now() - began) / 1000;
    gc?.();
    const used = { heapUsed: live(), rss: process.memoryUsage().rss };
    const byRole = new Map<string, { parties: number; records: number }>();
    for (const p of script.parties) {
      const role = p.full ? `${p.role}(full)` : p.role;
      const r = byRole.get(role) ?? { parties: 0, records: 0 };
      r.parties++;
      r.records += (await w.log(p.name)).size;
      byRole.set(role, r);
    }
    const refused = outcomes.filter((o) => 'refused' in o).length;
    console.log(
      `${String(n).padStart(6)} voters: ${seconds.toFixed(1)} s, heap ${mb(used.heapUsed - base)} MB ` +
        `(${((used.heapUsed - base) / n / 1024).toFixed(0)} KB a voter), rss ${mb(used.rss)} MB, ` +
        `${refused} refused`,
    );
    for (const [role, r] of byRole)
      console.log(
        `         ${role.padEnd(13)} ${String(r.parties).padStart(6)} parties, ` +
          `${String(r.records).padStart(9)} records, ${(r.records / r.parties).toFixed(0)} each`,
      );
    // What the world keeps beside the stores: each party's held log, and its snapshot.
    const officer = script.parties.find((p) => p.role === 'officer')?.name ?? '';
    const officerLog = await w.log(officer);
    const json = officerLog.records().reduce((t, r) => t + JSON.stringify(r).length, 0);
    console.log(
      `         officer record as JSON: ${(json / officerLog.size).toFixed(0)} bytes on average, ` +
        `${mb(json)} MB for its ${officerLog.size} records`,
    );
    const kept = w as unknown as { logs: Map<string, unknown>; views: Map<string, unknown> };
    kept.logs.clear();
    kept.views.clear();
    gc?.();
    const stores = live() - base;
    console.log(
      `         without the world's held logs: ${mb(stores)} MB, so the held logs were ` +
        `${mb(used.heapUsed - base - stores)} MB`,
    );
    if (dir)
      console.log(`         snapshot ${writeHeapSnapshot(join(dir, `world-${n}.heapsnapshot`))}`);
  }
}

await main();
