/**
 * `npm run relay -w vt -- --key-file <path> [--port N]`: vt's loopback relay, a courier box for
 * daemons in separate processes (see `server.ts`).
 *
 * Prints `RELAY_MULTIADDR=<addr>` and then `RELAY_READY`, and `RELAY_STOPPED` on SIGTERM, as
 * upstream's relay does, so the differential runner starts both sides the same way. The key file
 * holds the relay's id; it is created once, 0600, and read on every later start.
 *
 * @module
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { bytesToHex, randomBytes } from '@cosys/crypto';

import { REPO_ROOT, inside } from '../daemon/start-args';
import { startRelay } from './server';
import { relayMultiaddr } from './wire';

const { values } = parseArgs({
  options: { 'key-file': { type: 'string' }, port: { type: 'string' }, 'delay-ms': { type: 'string' } },
});
const keyFile = values['key-file'];
const port = values.port === undefined ? 0 : Number(values.port);
const delayMs = Number(values['delay-ms'] ?? 0);
if (!keyFile || !(delayMs >= 0) || !Number.isInteger(port) || port < 0 || port > 65535) {
  process.stderr.write('usage: relay --key-file <path> [--port N] [--delay-ms N]\n');
  process.exit(2);
}
if (inside(resolve(keyFile), REPO_ROOT)) {
  process.stderr.write('relay: refused (inside-repo)\n');
  process.exit(2);
}

let relayId: string;
try {
  relayId = readFileSync(keyFile, 'utf8').trim();
} catch {
  relayId = bytesToHex(randomBytes(16));
  writeFileSync(keyFile, `${relayId}\n`, { mode: 0o600, flag: 'wx' });
}

const relay = await startRelay(relayId, port, delayMs);
process.stdout.write(`RELAY_MULTIADDR=${relayMultiaddr(relay.address)}\nRELAY_READY\n`);
process.on('SIGTERM', () => {
  void relay.stop();
  process.stdout.write('RELAY_STOPPED\n');
  process.exit(0);
});
