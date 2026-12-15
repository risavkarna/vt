/**
 * Builds vt's Parquet addon (`native/parquet`, Arrow and Parquet as a Node addon behind
 * `ParquetBridge`; ADR-0010 amendment of 2026-12-15) and puts it where `src/bridge/parquet-addon.ts`
 * looks: `vt-parquet.node` beside the crate. `npm run parquet-addon -w vt`. A development tool,
 * like the views addon: the addon is not committed, and the real-Parquet test runs only where it
 * is built.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const crate = join(import.meta.dirname, '..', 'native', 'parquet');
const target = process.env.CARGO_TARGET_DIR ?? join(crate, 'target');
execFileSync('cargo', ['build', '--release', '--locked'], {
  cwd: crate,
  stdio: 'inherit',
  env: { ...process.env, CARGO_TARGET_DIR: target },
});
const built = ['libvt_parquet.so', 'libvt_parquet.dylib', 'vt_parquet.dll']
  .map((name) => join(target, 'release', name))
  .find((path) => existsSync(path));
if (built === undefined) throw new Error('the addon was not built');
copyFileSync(built, join(crate, 'vt-parquet.node'));
console.log(`built ${join(crate, 'vt-parquet.node')}`);
