/**
 * The real `ParquetBridge` (ADR-0010 amendment of 2026-12-15, issue #852 step 1): local files
 * decoded by vt's Rust addon (`native/parquet`, Arrow and Parquet at the versions DataFusion
 * 55.2 already carries), built with `npm run parquet-addon -w vt`. Values cross as JSON from
 * the addon; binary cells arrive as `{"$bytes": [...]}` and become `Uint8Array` here. Integers
 * past JavaScript's safe range lose precision in JSON numbers: the addon documents the same
 * limit, and snapshot columns that need exact 64-bit ids should not ride this adapter yet.
 *
 * A scan projects the requested columns decoded, plus any filter column not already among
 * them (the addon filters over decoded batches), and strips the extra columns again here.
 *
 * @module
 */

import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { SqlValue } from '@quereus/quereus';

import type { ParquetBridge, ParquetFilter } from './parquet-module';

interface ParquetAddon {
  parquetSchema(path: string): string;
  parquetScan(path: string, projected: string[], filtersJson: string): string;
}

export const DEFAULT_ADDON = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  'native',
  'parquet',
  'vt-parquet.node',
);

/** The Parquet addon at `env.VT_PARQUET_ADDON` or the default build; null when neither is there. */
export function loadParquetAddon(
  env: Readonly<Record<string, string | undefined>> = process.env,
): ParquetAddon | null {
  const path = env['VT_PARQUET_ADDON'] ?? DEFAULT_ADDON;
  if (!existsSync(path)) return null;
  return createRequire(import.meta.url)(path) as ParquetAddon;
}

/** A `ParquetBridge` over local files through the addon. The file URI is a path. */
export class AddonParquetBridge implements ParquetBridge {
  constructor(private readonly addon: ParquetAddon) {}

  async getSchema(fileUri: string): Promise<{ columns: readonly string[]; rowCount: number }> {
    const parsed = JSON.parse(this.addon.parquetSchema(fileUri)) as {
      columns: { name: string }[];
      rowCount: number;
    };
    return { columns: parsed.columns.map((c) => c.name), rowCount: parsed.rowCount };
  }

  async *scan(
    fileUri: string,
    projectedColumns: readonly string[],
    filters: readonly ParquetFilter[],
  ): AsyncIterable<readonly SqlValue[]> {
    const extra = [...new Set(filters.map((f) => f.column).filter((c) => !projectedColumns.includes(c)))];
    const projected = [...projectedColumns, ...extra];
    const wire = filters.map((f) => ({
      column: f.column,
      op: f.op,
      value: f.values[0] instanceof Uint8Array ? { $bytes: [...(f.values[0] as Uint8Array)] } : (f.values[0] ?? null),
    }));
    const rows = JSON.parse(this.addon.parquetScan(fileUri, projected, JSON.stringify(wire))) as unknown[][];
    const at = projectedColumns.map((c) => projected.indexOf(c));
    for (const row of rows) yield at.map((i) => revive(row[i]));
  }
}

const revive = (value: unknown): SqlValue => {
  if (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Array.isArray((value as { $bytes?: unknown }).$bytes)
  )
    return Uint8Array.from((value as { $bytes: number[] }).$bytes);
  return value as SqlValue;
};
