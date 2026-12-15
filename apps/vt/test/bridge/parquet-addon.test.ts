/**
 * The real Parquet decode step (ADR-0010 amendment of 2026-12-15, issue #852 step 1): a committed
 * `.parquet` fixture read through the Rust addon (`native/parquet`) behind the same
 * `ParquetBridge` contract the fake-bridge test in `parquet-module.test.ts` proves. Skipped
 * where the addon is not built, like the views law: `npm run parquet-addon -w vt`.
 */

import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import { AddonParquetBridge, loadParquetAddon } from '../../src/bridge/parquet-addon';
import { openParquetDatabase } from '../../src/bridge/parquet-module';

const addon = loadParquetAddon();
const FIXTURE = fileURLToPath(new URL('../fixtures/cold.parquet', import.meta.url));

const select = async (sql: string): Promise<unknown[]> => {
  const db = openParquetDatabase(new AddonParquetBridge(addon!));
  await db.exec(
    `CREATE TABLE cold (a integer, b text) USING parquet(fileUri='${FIXTURE.replaceAll("'", "''")}')`,
  );
  const out: unknown[] = [];
  for await (const row of db.eval(sql)) out.push(row);
  return out;
};

describe.skipIf(addon === null)('parquet addon: real files through the bridge contract', () => {
  test('the fixture schema is its two columns and three rows', async () => {
    const bridge = new AddonParquetBridge(addon!);
    await expect(bridge.getSchema(FIXTURE)).resolves.toEqual({ columns: ['a', 'b'], rowCount: 3 });
  });

  test('a full scan answers the fixture rows', async () => {
    await expect(select('SELECT a, b FROM cold')).resolves.toEqual([
      { a: 1, b: 'a' },
      { a: 2, b: 'b' },
      { a: 3, b: 'c' },
    ]);
  });

  test('a pushed filter narrows in the addon, including on an unprojected column', async () => {
    await expect(select('SELECT b FROM cold WHERE a > 1')).resolves.toEqual([{ b: 'b' }, { b: 'c' }]);
    await expect(select(`SELECT a FROM cold WHERE b = 'b'`)).resolves.toEqual([{ a: 2 }]);
  });

  test('two pushed predicates on one column both bind', async () => {
    await expect(select('SELECT a, b FROM cold WHERE a >= 2 AND a <= 2')).resolves.toEqual([
      { a: 2, b: 'b' },
    ]);
  });

  test('a live table joins the snapshot table in one database', async () => {
    const db = openParquetDatabase(new AddonParquetBridge(addon!));
    await db.exec(
      `CREATE TABLE cold (a integer, b text) USING parquet(fileUri='${FIXTURE.replaceAll("'", "''")}')`,
    );
    await db.exec('CREATE TABLE live (a integer, note text)');
    await db.exec(`INSERT INTO live VALUES (2, 'today'), (9, 'gone')`);
    const out: unknown[] = [];
    for await (const row of db.eval(
      'SELECT l.note, c.b FROM live l JOIN cold c ON c.a = l.a ORDER BY l.a',
    ))
      out.push(row);
    expect(out).toEqual([{ note: 'today', b: 'b' }]);
  });

  test('the fixture path joins the fixture directory as given', () => {
    expect(FIXTURE.endsWith(join('fixtures', 'cold.parquet'))).toBe(true);
  });
});
