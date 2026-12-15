/**
 * Builds vt's Flight addon (`native/flight`, the napi door over `native/flight-core`; ADR-0010
 * amendment of 2026-12-15) and puts it where `src/bridge/flight.ts` looks: `vt-flight.node`
 * beside the crate. `npm run flight-addon -w vt`. Like the views and parquet addons it is not
 * committed; the CLI refuses to serve without it.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const crate = join(import.meta.dirname, '..', 'native', 'flight');
const target = process.env.CARGO_TARGET_DIR ?? join(crate, 'target');
execFileSync('cargo', ['build', '--release', '--locked'], {
  cwd: crate,
  stdio: 'inherit',
  env: { ...process.env, CARGO_TARGET_DIR: target },
});
const built = ['libvt_flight.so', 'libvt_flight.dylib', 'vt_flight.dll']
  .map((name) => join(target, 'release', name))
  .find((path) => existsSync(path));
if (built === undefined) throw new Error('the addon was not built');
copyFileSync(built, join(crate, 'vt-flight.node'));
console.log(`built ${join(crate, 'vt-flight.node')}`);
