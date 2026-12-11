/**
 * Builds vt's views addon (`native/views`, DataFusion as a Node addon; ADR-0010 §2, plan 7.1) and
 * puts it where `src/views/views.ts` looks: `vt-views.node` beside the crate. `npm run
 * views-addon -w vt`. A development tool, like tda's `npm run iroh:addon`: the addon is not
 * committed, and the view law runs only where it is built.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const crate = join(import.meta.dirname, '..', 'native', 'views');
const target = process.env.CARGO_TARGET_DIR ?? join(crate, 'target');
execFileSync('cargo', ['build', '--release', '--locked'], {
  cwd: crate,
  stdio: 'inherit',
  env: { ...process.env, CARGO_TARGET_DIR: target },
});
const built = ['libvt_views.so', 'libvt_views.dylib', 'vt_views.dll']
  .map((name) => join(target, 'release', name))
  .find((path) => existsSync(path));
if (built === undefined) throw new Error('the addon was not built');
copyFileSync(built, join(crate, 'vt-views.node'));
console.log(`built ${join(crate, 'vt-views.node')}`);
