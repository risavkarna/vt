/**
 * Law K1 (ADR-0010): the CoSys storage box and the bridge storage box give the same answer for
 * every log and every as-of cut. Checked directly over seeded records, beside the conformance suite
 * that holds each box to a `PenLog`.
 */

import { PenLog, gen, readAsOf, type Gen, type Rec, type View } from '@cosys/meta';
import { expect } from 'vitest';

import { openSqliteStorage } from '../../src/boxes/sqlite';
import { openQuereusStorage } from '../../src/bridge/quereus-storage';
import { keeps } from '../support/law';
import { forAllAsync } from '../support/law';

type Body = { readonly n: number };

const record: Gen<Rec<Body>> = (r) => ({
  id: `r${gen.int(0, 24)(r)}`,
  concept: gen.pick(['ballot@1', 'vote@1', 'seal@1'])(r),
  author: gen.pick(['k1', 'k2'])(r),
  stamp: gen.int(0, 20)(r),
  entity: `e${gen.int(0, 3)(r)}`,
  refs: gen.int(0, 3)(r) === 0 ? [{ role: 'supersedes', target: `r${gen.int(0, 24)(r)}` }] : [],
  body: { n: gen.int(0, 4)(r) },
});

const byConcept: View<Record<string, number>, Body> = {
  name: 'by-concept',
  of: (records) => {
    const out: Record<string, number> = {};
    for (const x of records) out[x.concept] = (out[x.concept] ?? 0) + x.body.n;
    return out;
  },
};

const json = (x: unknown): string => JSON.stringify(x);

keeps(
  'K1',
  'the SQLite box and the Quereus bridge box give the same log, views and every as-of cut',
  async () => {
    await forAllAsync(
      'K1 over both storage boxes',
      (r) => ({ records: gen.array(record, 40)(r), t: gen.int(-1, 21)(r) }),
      async ({ records, t }) => {
        const sqlite = openSqliteStorage<Body>(':memory:', () => 0);
        const bridge = await openQuereusStorage<Body>(() => 0);
        try {
          for (const r of records) {
            await sqlite.box.append(r);
            await bridge.box.append(r);
          }
          const log = PenLog.of<Body>(records.filter((r, i) => records.findIndex((x) => x.id === r.id) === i));
          return (
            json(await sqlite.box.log()) === json(await bridge.box.log()) &&
            json(await sqlite.box.log(t)) === json(await bridge.box.log(t)) &&
            json(await sqlite.box.view(byConcept)) === json(await bridge.box.view(byConcept)) &&
            json(await sqlite.box.view(byConcept, t)) ===
              json(await bridge.box.view(byConcept, t)) &&
            json(await bridge.box.log()) === json(log.records()) &&
            json(await bridge.box.log(t)) === json(log.asOf(t).records()) &&
            json(await bridge.box.view(byConcept, t)) === json(readAsOf(byConcept, log, t))
          );
        } finally {
          sqlite.close();
        }
      },
      { seed: 11, runs: 40 },
    );
    expect(true).toBe(true);
  },
);
