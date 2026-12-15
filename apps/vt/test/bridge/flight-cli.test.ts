/**
 * `vt flight serve` (ADR-0010 amendment of 2026-12-15): the desktop sidecar inside the vt CLI.
 * The round trip itself (auth, signed tickets, streaming) is proven in the Rust core's test;
 * here the CLI door is proven: it comes up on loopback with a ready line and a real port, and
 * refuses a token file that is not 0600. Skipped where the addon is not built.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { chmodSync, copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, test } from 'vitest';

import { loadFlightAddon } from '../../src/bridge/flight';

const VT_DIR = fileURLToPath(new URL('../../', import.meta.url));
const FIXTURE = fileURLToPath(new URL('../fixtures/cold.parquet', import.meta.url));
const addon = loadFlightAddon();

interface Run {
  readonly child: ChildProcess;
  out: string;
  err: string;
}

function serve(dir: string, tokenFile: string, mode: number): Run {
  writeFileSync(tokenFile, `${'ab'.repeat(32)}\n`, { mode });
  chmodSync(tokenFile, mode);
  const child = spawn(
    process.execPath,
    [
      '--import',
      'tsx',
      'src/bin/vt.ts',
      'flight',
      'serve',
      '--dir',
      dir,
      '--port',
      '0',
      '--token-file',
      tokenFile,
    ],
    { cwd: VT_DIR, env: { ...process.env, FORCE_COLOR: '0' }, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const run: Run = { child, out: '', err: '' };
  child.stdout?.on('data', (d: Buffer) => void (run.out += d.toString()));
  child.stderr?.on('data', (d: Buffer) => void (run.err += d.toString()));
  return run;
}

async function until(run: Run, test: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 60_000;
  while (!test()) {
    if (run.child.exitCode !== null) throw new Error(`${what}: exited ${run.child.exitCode}: ${run.err}`);
    if (Date.now() > deadline) throw new Error(`${what}: timed out: ${run.out} ${run.err}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

describe.skipIf(addon === null)('vt flight serve (the sidecar in the CLI)', () => {
  const runs: Run[] = [];
  const roots: string[] = [];
  afterEach(async () => {
    for (const run of runs.splice(0)) {
      if (run.child.exitCode !== null) continue;
      run.child.kill('SIGTERM');
      await new Promise((r) => {
        run.child.once('exit', r);
        setTimeout(() => {
          run.child.kill('SIGKILL');
          r(undefined);
        }, 5_000).unref();
      });
    }
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  test('serves the snapshot directory on loopback with a ready line', async () => {
    const root = mkdtempSync(join(tmpdir(), 'vt-flight-cli-'));
    roots.push(root);
    copyFileSync(FIXTURE, join(root, 'cold.parquet'));
    const run = serve(root, join(root, 'flight.token'), 0o600);
    runs.push(run);
    await until(run, () => /^VT-FLIGHT-READY port=\d+$/m.test(run.out), 'the sidecar to come up');
    const port = Number(/^VT-FLIGHT-READY port=(\d+)$/m.exec(run.out)?.[1]);
    expect(port).toBeGreaterThan(0);
    expect(run.err).toBe('');
  });

  test('refuses a token file that is not 0600', async () => {
    const root = mkdtempSync(join(tmpdir(), 'vt-flight-cli-'));
    roots.push(root);
    const run = serve(root, join(root, 'flight.token'), 0o644);
    runs.push(run);
    await until(run, () => run.child.exitCode !== null, 'the sidecar to refuse');
    expect(run.child.exitCode).toBe(1);
    expect(run.err).toContain('0600');
    expect(run.out).toBe('');
  });
});
