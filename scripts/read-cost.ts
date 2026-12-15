/**
 * What a read costs through each storage box, by hand: `npx tsx scripts/read-cost.ts`.
 *
 * It is not a test and not in `verify`: it prints numbers for `docs/review/` and nothing it does
 * can fail. Run it on an idle machine. `log()` and `view()` rebuild a `PenLog` from the rows on
 * every call, so what this measures is the metadata package's fold, not the store (2026-12-14,
 * remeasured 2026-12-15 after `PenLog.of` became a single pass).
 *
 * @module
 */

import type { Rec, View } from '@cosys/meta';

import { openSqliteStorage } from '../src/boxes/sqlite';
import { memoryStorage, type StorageBox } from '../src/boxes/storage';

const N = 8000;
const BODY = { note: 'x'.repeat(200) };
const records: Rec<typeof BODY>[] = Array.from({ length: N }, (_, i) => ({
  id: `r${String(i).padStart(6, '0')}`,
  concept: 'USER',
  author: 'a'.repeat(64),
  stamp: 1_000 + i,
  entity: 'network/n/user/u',
  refs: [],
  body: BODY,
}));

/** A view whose fold touches every record, so a lazy one cannot skip the work. */
const count: View<number, typeof BODY> = {
  name: 'count',
  of: (rs) => rs.reduce((n, r) => n + (r.stamp > 0 ? 1 : 0), 0),
};

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)] ?? 0;
};

async function measure(name: string, box: StorageBox<typeof BODY>): Promise<void> {
  for (const r of records) await box.append(r);
  const logs: number[] = [];
  const views: number[] = [];
  for (let i = 0; i < 5; i++) {
    let t0 = performance.now();
    await box.log();
    logs.push(performance.now() - t0);
    t0 = performance.now();
    await box.view(count);
    views.push(performance.now() - t0);
  }
  console.log(
    `${name} (${N} records, 200-byte body): log ${median(logs).toFixed(0)} ms, ` +
      `view ${median(views).toFixed(0)} ms`,
  );
}

await measure('memory box', memoryStorage<typeof BODY>(() => 0));
await measure('sqlite box', openSqliteStorage<typeof BODY>(':memory:', () => 0).box);
