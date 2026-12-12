/**
 * `add-key --recovery` on one officer daemon costs the prompts upstream counts. Upstream's vault
 * counts a prompt when it opens a secret that needs the user (`getSecret`), so the verb costs its
 * preflight and its signature; storing the new key (`putSecret`) costs none.
 */

import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bytesToHex } from '@cosys/crypto';
import { expect, test } from 'vitest';

import { MemoryHub } from '../../src/boxes/courier';
import type { Answer, Reply } from '../../src/ctl/protocol';
import { runDaemon, type Daemon } from '../../src/daemon/main';
import { handle } from '../../src/daemon/peer';

async function officer(dir: string): Promise<Daemon> {
  const hub = new MemoryHub();
  const d = await runDaemon(
    {
      role: 'officer',
      label: 'officer',
      party: 'cosys-officer',
      peerDir: dir,
      relayEnv: join(dir, 'relay.env'),
      posture: 'production',
      acceptTokenAttestations: false,
      relayReadyMs: 5000,
    },
    {
      out: () => {},
      exit: () => {},
      courier: (party, on) => hub.join(party, on),
      relays: ['/ip4/127.0.0.1/tcp/1/p2p/relaytest'],
    },
  );
  if (!d) throw new Error('the officer did not boot');
  return d;
}

const call = (d: Daemon, verb: string, args: Answer = {}): Promise<Reply> =>
  handle(d.peer, d.registry, 'officer', verb, args);

test('a recovery key costs the preflight and the signature, and a second costs the preflight', async () => {
  const root = mkdtempSync(join(tmpdir(), 'vt-recovery-'));
  const token = join(root, 'a.token');
  writeFileSync(token, `${bytesToHex(new Uint8Array(32).fill(7))}\n`, { mode: 0o600 });
  chmodSync(token, 0o600);
  const d = await officer(join(root, 'run', 'cosys-officer', 'officer'));
  try {
    const founded = await call(d, 'found', { name: 'River Town', tokenFile: token });
    if (!founded.body.ok) throw new Error(JSON.stringify(founded.body.error));
    const network = String(founded.body.result.networkHash);
    const before = d.peer.authPrompts;
    const added = await call(d, 'add-key', { network, recovery: true, tokenFile: token });
    expect(added.body).toMatchObject({ ok: true, result: { recovery: true, signatures: 1 } });
    expect(d.peer.authPrompts - before).toBe(2);
    // A second is refused after the preflight, where upstream refuses it.
    const again = await call(d, 'add-key', { network, recovery: true, tokenFile: token });
    expect(again.body).toMatchObject({ ok: false, error: { code: 'recovery-key-exists' } });
    expect(d.peer.authPrompts - before).toBe(3);
  } finally {
    await d.stop('test');
    rmSync(root, { recursive: true, force: true });
  }
});
