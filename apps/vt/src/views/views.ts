/**
 * Views over the log through DataFusion (ADR-0010 §2, plan task 7.1). A view is a projection of the
 * records it reads into flat tables, and SQL over those tables. The SQL runs in DataFusion, at the
 * version tda's SOMA plans pin (tda ADR-01), through vt's own addon (`native/views`, built with
 * `npm run vt:views-addon`). Nothing else changes: the log stays in the storage box, and the folds
 * in `src/election/` stay the reference each view must agree with, record set by record set (the
 * view law in `test/views/views.test.ts`).
 *
 * Values reach the SQL only as table rows, never spliced into its text: an election's id and its
 * quorum travel in a one-row `params` table.
 *
 * @module
 */

import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { targets, type PenLog } from '@cosys/meta';

import { KEY_RELEASE, REGISTRATION_DECISION, REGISTRATION_REQUEST, key } from '../concepts';
import type { ElectionBody } from '../election/election';
import type { DecisionBody, RequestBody } from '../election/registration';

export type ColumnType = 'text' | 'int' | 'bool';
export interface Table {
  readonly columns: readonly (readonly [string, ColumnType])[];
  readonly rows: readonly (readonly (string | number | boolean | null)[])[];
}
export type Row = Readonly<Record<string, string | number | boolean | null>>;

/** Runs SQL over named tables. */
export interface ViewEngine {
  query(tables: Readonly<Record<string, Table>>, sql: string): Promise<Row[]>;
  /**
   * Runs a Substrait plan (protobuf bytes, as `produceSubstrait` returns) over the same tables,
   * answering the same rows as the SQL it was produced from. A plan reads only the tables handed
   * in, by name, and one that would define, write or set anything is refused. Present only where
   * the loaded addon exports it (ADR-0010 amendment of 2026-12-26).
   */
  runSubstrait?(tables: Readonly<Record<string, Table>>, plan: Uint8Array): Promise<Row[]>;
  /**
   * Produces Substrait plan bytes for `sql` over the same tables, under the same read-only rule as
   * `query`. Present only where the loaded addon exports it.
   */
  produceSubstrait?(tables: Readonly<Record<string, Table>>, sql: string): Promise<Uint8Array>;
}

export const DEFAULT_ADDON = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  'native',
  'views',
  'vt-views.node',
);

/** DataFusion through the addon `VT_VIEWS_ADDON` names or the default build; null when neither is there. */
export function loadDataFusion(
  env: Readonly<Record<string, string | undefined>>,
): ViewEngine | null {
  const path = env['VT_VIEWS_ADDON']?.trim() || DEFAULT_ADDON;
  if (!existsSync(path)) return null;
  const addon = createRequire(import.meta.url)(path) as {
    query(tables: string, sql: string): Promise<string>;
    querySubstrait?(tables: string, plan: Buffer): Promise<string>;
    sqlToSubstrait?(tables: string, sql: string): Promise<Buffer>;
  };
  const engine: ViewEngine = {
    query: async (tables, sql) =>
      JSON.parse(await addon.query(JSON.stringify(tables), sql)) as Row[],
  };
  const { querySubstrait, sqlToSubstrait } = addon;
  if (querySubstrait)
    engine.runSubstrait = async (tables, plan) =>
      JSON.parse(await querySubstrait(JSON.stringify(tables), Buffer.from(plan))) as Row[];
  if (sqlToSubstrait)
    engine.produceSubstrait = async (tables, sql) =>
      new Uint8Array(await sqlToSubstrait(JSON.stringify(tables), sql));
  return engine;
}

const params = (electionId: string, need: number): Table => ({
  columns: [
    ['election', 'text'],
    ['need', 'int'],
  ],
  rows: [[electionId, need]],
});

const names = (column: string, values: readonly string[]): Table => ({
  columns: [[column, 'text']],
  rows: values.map((v) => [v]),
});

/** The tables the registration views read. */
export function registrationTables(
  log: PenLog,
  e: ElectionBody,
  electionId: string,
): Record<string, Table> {
  const requests: (readonly [string, string, string])[] = [];
  const decisions: (readonly [string, string, string])[] = [];
  for (const r of log.records()) {
    if (r.concept === key(REGISTRATION_REQUEST))
      requests.push([r.id, r.author, (r.body as RequestBody).election]);
    if (r.concept === key(REGISTRATION_DECISION))
      for (const t of targets(r, 'decides'))
        decisions.push([r.author, t, (r.body as DecisionBody).outcome]);
  }
  return {
    params: params(electionId, e.officerNeed),
    officers: names('name', e.officers),
    requests: {
      columns: [
        ['id', 'text'],
        ['voter', 'text'],
        ['election', 'text'],
      ],
      rows: requests,
    },
    decisions: {
      columns: [
        ['officer', 'text'],
        ['target', 'text'],
        ['outcome', 'text'],
      ],
      rows: decisions,
    },
  };
}

/**
 * The voters approved so far, as `approved` in `registration.ts` folds them: a quorum of distinct
 * officers decided `a` on the voter's request and none decided `r`.
 */
export const APPROVED_SQL = `
WITH d AS (
  SELECT DISTINCT r.voter, d.officer, d.outcome
  FROM requests r
  JOIN params p ON r.election = p.election
  JOIN decisions d ON d.target = r.id
  JOIN officers o ON o.name = d.officer
),
c AS (
  SELECT voter,
         count(DISTINCT CASE WHEN outcome = 'a' THEN officer END) AS na,
         count(DISTINCT CASE WHEN outcome = 'r' THEN officer END) AS nr
  FROM d GROUP BY voter
)
SELECT c.voter FROM c CROSS JOIN params p WHERE c.nr = 0 AND c.na >= p.need ORDER BY c.voter`;

export async function approvedView(
  engine: ViewEngine,
  log: PenLog,
  e: ElectionBody,
  electionId: string,
): Promise<string[]> {
  const rows = await engine.query(registrationTables(log, e, electionId), APPROVED_SQL);
  return rows.map((r) => r['voter'] as string);
}

/** The tables the release view reads. */
export function releaseTables(
  log: PenLog,
  e: ElectionBody,
  electionId: string,
): Record<string, Table> {
  return {
    params: params(electionId, e.keyholderNeed),
    keyholders: names('name', e.keyholders),
    releases: {
      columns: [
        ['author', 'text'],
        ['election', 'text'],
      ],
      rows: log
        .ofConcept(key(KEY_RELEASE))
        .map((r) => [r.author, (r.body as { election: string }).election]),
    },
  };
}

/** How many keyholders released a share, and how many are needed, as `releaseCount` gives them. */
export const RELEASES_SQL = `
SELECT count(DISTINCT r.author) AS released, max(p.need) AS need
FROM params p
LEFT JOIN releases r ON r.election = p.election AND r.author IN (SELECT name FROM keyholders)`;

export async function releasesView(
  engine: ViewEngine,
  log: PenLog,
  e: ElectionBody,
  electionId: string,
): Promise<{ released: number; need: number }> {
  const [row] = await engine.query(releaseTables(log, e, electionId), RELEASES_SQL);
  return {
    released: Number(row?.['released'] ?? 0),
    need: Number(row?.['need'] ?? e.keyholderNeed),
  };
}
