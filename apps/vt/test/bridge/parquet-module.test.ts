/**
 * The Parquet virtual-table spike (ADR-0010 amendment of 2026-12-15, issue #852 first slice)
 * against a fake bridge: the module contract (declared columns, pushed filters, refusals) is
 * what is proven here. Real Parquet decoding is the adapter's job and lands later behind the
 * same `ParquetBridge` interface; nothing here reads a `.parquet` file.
 */

import { expect, test } from 'vitest';

import {
  openParquetDatabase,
  type ParquetBridge,
  type ParquetFilter,
  type SqlValue,
} from '../../src/bridge/parquet-module';

interface Scan {
  readonly fileUri: string;
  readonly projected: readonly string[];
  readonly filters: readonly ParquetFilter[];
}

const ROWS: readonly (readonly SqlValue[])[] = [
  [1, 'a'],
  [2, 'b'],
  [3, 'c'],
];

function fakeBridge(scans: Scan[]): ParquetBridge {
  const matches = (row: readonly SqlValue[], f: ParquetFilter, columns: readonly string[]): boolean => {
    const v = row[columns.indexOf(f.column)] as SqlValue;
    const t = f.values[0] as SqlValue;
    switch (f.op) {
      case '=':
        return v === t;
      case '>':
        return (v as number) > (t as number);
      case '>=':
        return (v as number) >= (t as number);
      case '<':
        return (v as number) < (t as number);
      case '<=':
        return (v as number) <= (t as number);
    }
  };
  return {
    getSchema: async () => ({ columns: ['a', 'b'], rowCount: ROWS.length }),
    scan: async function* (fileUri, projected, filters) {
      scans.push({ fileUri, projected: [...projected], filters: [...filters] });
      const at = projected.map((c) => ['a', 'b'].indexOf(c));
      for (const row of ROWS)
        if (filters.every((f) => matches(row, f, ['a', 'b'])))
          yield at.map((i) => row[i] as SqlValue);
    },
  };
}

async function opened(scans: Scan[] = []): Promise<ReturnType<typeof openParquetDatabase>> {
  const db = openParquetDatabase(fakeBridge(scans));
  await db.exec(`CREATE TABLE cold (a integer, b text) USING parquet(fileUri='cold.parquet')`);
  return db;
}

const select = async (
  db: ReturnType<typeof openParquetDatabase>,
  sql: string,
): Promise<unknown[]> => {
  const out: unknown[] = [];
  for await (const row of db.eval(sql)) out.push(row);
  return out;
};

test('a declared snapshot table reads through with no predicate pushed', async () => {
  const scans: Scan[] = [];
  const db = await opened(scans);
  expect(await select(db, 'SELECT a, b FROM cold')).toEqual([
    { a: 1, b: 'a' },
    { a: 2, b: 'b' },
    { a: 3, b: 'c' },
  ]);
  expect(scans).toEqual([{ fileUri: 'cold.parquet', projected: ['a', 'b'], filters: [] }]);
});

test('a usable comparison is pushed to the bridge, and the answer is the filtered rows', async () => {
  const scans: Scan[] = [];
  const db = await opened(scans);
  expect(await select(db, `SELECT b FROM cold WHERE a > 1`)).toEqual([{ b: 'b' }, { b: 'c' }]);
  expect(scans.at(-1)?.filters).toEqual([{ column: 'a', op: '>', values: [1] }]);
});

test('an unclaimed predicate still answers, filtered by the engine', async () => {
  const db = await opened();
  expect(await select(db, `SELECT b FROM cold WHERE b LIKE 'a%'`)).toEqual([{ b: 'a' }]);
});

test('writes are refused as read-only', async () => {
  const db = await opened();
  await expect(db.exec(`INSERT INTO cold VALUES (4, 'd')`)).rejects.toThrow(/read-only/);
  await expect(db.exec(`UPDATE cold SET b = 'z' WHERE a = 1`)).rejects.toThrow(/read-only/);
});

test('the DDL columns must be the file columns, in order', async () => {
  const db = openParquetDatabase(fakeBridge([]));
  await expect(
    db.exec(`CREATE TABLE wrong (b text, a integer) USING parquet(fileUri='cold.parquet')`),
  ).rejects.toThrow(/has columns \[a, b\], the table declares \[b, a\]/);
});

test('dropping the table forgets it and touches no file', async () => {
  const db = await opened();
  await db.exec('DROP TABLE cold');
  await expect(select(db, 'SELECT a FROM cold')).rejects.toThrow(/not found/);
});
