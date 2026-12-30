/**
 * The view law (plan task 7.1; ADR-0010 §2): a view DataFusion answers over the projected tables
 * equals the fold in `src/election/` over the same records, for every seeded log. It runs when vt's
 * views addon is built (`npm run vt:views-addon`, or `VT_VIEWS_ADDON`), and is left out otherwise.
 */

import { PenLog, gen, type Gen, type Rec } from '@cosys/meta';
import { describe, expect, it } from 'vitest';

import { createElection, type ElectionBody } from '../../src/election/election';
import { releaseCount } from '../../src/election/keys';
import { approved, decide, requestRegistration } from '../../src/election/registration';
import { KEY_RELEASE, key } from '../../src/concepts';
import { record } from '../../src/records';
import {
  APPROVED_SQL,
  approvedView,
  loadDataFusion,
  registrationTables,
  releasesView,
} from '../../src/views/views';
import { forAllAsync } from '../support/law';

const ENGINE = loadDataFusion(process.env);

const E: ElectionBody = {
  title: 'Board 2027',
  officers: ['o1', 'o2', 'o3'],
  officerNeed: 2,
  tsas: ['t1', 't2', 't3'],
  tsaNeed: 2,
  keyholders: ['k1', 'k2', 'k3'],
  keyholderNeed: 2,
  ballots: [{ id: 'chair', options: ['asha', 'bimal'] }],
  registrationEnds: 10,
  draftsClose: 20,
  castingOpens: 21,
  castingCloses: 30,
};
const el = createElection('o1', 1, E);
const other = createElection('o2', 1, { ...E, title: 'Another' });

/** Requests for some voters (in this election or another), then decisions by officers and outsiders. */
const registrationLog: Gen<PenLog> = (r) => {
  const recs: Rec[] = [el, other];
  const requests: Rec[] = [];
  for (const v of ['v1', 'v2', 'v3', 'v4', 'v5'])
    if (gen.int(0, 3)(r) > 0) {
      const req = requestRegistration(v, gen.int(0, 4)(r) > 0 ? el.id : other.id, gen.int(2, 6)(r));
      requests.push(req);
      recs.push(req);
    }
  const n = gen.int(0, 14)(r);
  for (let i = 0; i < n && requests.length > 0; i++) {
    const target = requests[gen.int(0, requests.length - 1)(r)] as Rec;
    const by = gen.pick(['o1', 'o2', 'o3', 'o1', 'o2', 'x9'] as const)(r);
    const outcome = gen.int(0, 4)(r) > 0 ? 'a' : 'r';
    const d =
      by === 'x9'
        ? record({
            concept: 'registration_decision@1',
            author: by,
            stamp: 7,
            entity: target.entity,
            refs: [{ role: 'decides', target: target.id }],
            body: { outcome },
          })
        : decide(by, E, target, outcome, 7 + i);
    recs.push(d);
  }
  return PenLog.of<unknown>(recs);
};

const releaseLog: Gen<PenLog> = (r) => {
  const recs: Rec[] = [el];
  const n = gen.int(0, 8)(r);
  for (let i = 0; i < n; i++)
    recs.push(
      record({
        concept: key(KEY_RELEASE),
        author: gen.pick(['k1', 'k2', 'k3', 'k9'] as const)(r),
        stamp: 30 + i,
        entity: `${el.id}/release/${i}`,
        body: {
          election: gen.int(0, 3)(r) > 0 ? el.id : other.id,
          share: { identifier: 'x', signingShare: 'y' },
        },
      }),
    );
  return PenLog.of<unknown>(recs);
};

describe.skipIf(ENGINE === null)('views through DataFusion', () => {
  const engine = ENGINE as NonNullable<typeof ENGINE>;

  it('the approved voters view equals the registration fold, for every seeded log', async () => {
    let some = 0;
    await forAllAsync(
      'approved view',
      registrationLog,
      async (log) => {
        const want = approved(log, E, el.id);
        if (want.length > 0) some++;
        return JSON.stringify(await approvedView(engine, log, E, el.id)) === JSON.stringify(want);
      },
      { seed: 71, runs: 120 },
    );
    expect(some).toBeGreaterThan(20);
  });

  it('the released shares view equals releaseCount, for every seeded log', async () => {
    await forAllAsync(
      'releases view',
      releaseLog,
      async (log) =>
        JSON.stringify(await releasesView(engine, log, E, el.id)) ===
        JSON.stringify(releaseCount(log, E, el.id)),
      { seed: 72, runs: 120 },
    );
  });

  it('runs queries only: a statement that would write or read a file is refused', async () => {
    for (const sql of [
      "CREATE EXTERNAL TABLE t STORED AS CSV LOCATION '/etc/passwd'",
      'CREATE TABLE t AS SELECT 1',
      'INSERT INTO officers VALUES (1)',
      "SET datafusion.execution.batch_size = '1'",
    ])
      await expect(
        engine.query({ officers: { columns: [['name', 'text']], rows: [] } }, sql),
      ).rejects.toThrow();
  });

  // Substrait (ADR-0010 amendment of 2026-12-26): a plan is another way to ask the same view, and
  // is held to the same rules as SQL.
  const substrait = (): Required<Pick<typeof engine, 'runSubstrait' | 'produceSubstrait'>> => {
    const { runSubstrait, produceSubstrait } = engine;
    if (!runSubstrait || !produceSubstrait) throw new Error('the views addon has no Substrait');
    return { runSubstrait, produceSubstrait };
  };

  it('a Substrait plan answers the rows of the SQL it was produced from, for every seeded log', async () => {
    const { runSubstrait, produceSubstrait } = substrait();
    let some = 0;
    await forAllAsync(
      'substrait view',
      registrationLog,
      async (log) => {
        const tables = registrationTables(log, E, el.id);
        const viaSql = await engine.query(tables, APPROVED_SQL);
        if (viaSql.length > 0) some++;
        const plan = await produceSubstrait(tables, APPROVED_SQL);
        return JSON.stringify(await runSubstrait(tables, plan)) === JSON.stringify(viaSql);
      },
      { seed: 73, runs: 60 },
    );
    expect(some).toBeGreaterThan(10);
  });

  it('plans are read-only too: no plan from a writing statement, no garbage, no table not handed in', async () => {
    const { runSubstrait, produceSubstrait } = substrait();
    const officers = { officers: { columns: [['name', 'text']] as [string, 'text'][], rows: [['o1']] } };
    for (const sql of [
      "CREATE EXTERNAL TABLE t STORED AS CSV LOCATION '/etc/passwd'",
      'CREATE TABLE t AS SELECT 1',
      'INSERT INTO officers VALUES (1)',
      "SET datafusion.execution.batch_size = '1'",
      "COPY (SELECT name FROM officers) TO '/tmp/vt-views-copy.csv'",
    ])
      await expect(produceSubstrait(officers, sql)).rejects.toThrow();
    await expect(runSubstrait(officers, new TextEncoder().encode('not a plan'))).rejects.toThrow();
    const plan = await produceSubstrait(officers, 'SELECT name FROM officers');
    expect(await runSubstrait(officers, plan)).toEqual([{ name: 'o1' }]);
    await expect(runSubstrait({}, plan)).rejects.toThrow();
  });
});
