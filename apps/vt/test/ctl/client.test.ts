/**
 * The control client makes one connection per call and keeps none open after it. A pooled socket
 * left idle near the daemon's keep-alive could be reused as the daemon closes it, and the next call
 * would come back `Unreachable` (ECONNRESET) depending on timing: the runner's `authority-join`
 * script failed that way at its `officer stop` under load, after the officer's socket had been idle
 * through twenty keyholder calls.
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { globalAgent } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test } from 'vitest';

import { callDaemon } from '../../src/ctl/client';
import { PORT_FILE, TOKEN_FILE } from '../../src/ctl/protocol';
import { serveCtl } from '../../src/ctl/server';

test('each call opens its own connection, and none is left open for the next', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vt-ctl-'));
  const token = 'c'.repeat(64);
  const { server, port } = await serveCtl(
    token,
    async (_role, verb) => ({ status: 200, body: { ok: true, result: { verb }, ms: 0 } }),
    () => undefined,
  );
  let connections = 0;
  server.on('connection', () => void (connections += 1));
  try {
    writeFileSync(join(dir, PORT_FILE), String(port));
    writeFileSync(join(dir, TOKEN_FILE), token, { mode: 0o600 });
    const pooled = (): number =>
      Object.values(globalAgent.freeSockets).reduce((n, s) => n + (s?.length ?? 0), 0);
    for (const verb of ['first', 'second', 'third']) {
      expect(await callDaemon(dir, 'officer', verb, {})).toEqual({
        status: 200,
        body: { ok: true, result: { verb }, ms: 0 },
      });
      expect(pooled()).toBe(0);
    }
    expect(connections).toBe(3);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
});
