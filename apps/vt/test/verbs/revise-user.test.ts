/**
 * `revise-user` on one officer daemon: a new name is a user record that supersedes the live one.
 */

import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bytesToHex } from '@cosys/crypto';
import { PenLog } from '@cosys/meta';
import { expect, test } from 'vitest';

import { MemoryHub } from '../../src/boxes/courier';
import { USER_KEY, authorityRegistry, key } from '../../src/concepts';
import type { Answer, Reply } from '../../src/ctl/protocol';
import { runDaemon, type Daemon } from '../../src/daemon/main';
import { handle } from '../../src/daemon/peer';
import { Directory } from '../../src/signing';
import { validate } from '../../src/validation';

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
const result = async (d: Daemon, verb: string, args: Answer = {}): Promise<Answer> => {
  const reply = await call(d, verb, args);
  if (!reply.body.ok) throw new Error(`${verb}: ${JSON.stringify(reply.body.error)}`);
  return reply.body.result;
};
const code = async (d: Daemon, verb: string, args: Answer): Promise<unknown> => {
  const reply = await call(d, verb, args);
  return reply.body.ok ? 'answered' : (reply.body.error as { code?: unknown }).code;
};

async function founded(): Promise<{ d: Daemon; token: string; net: string; done: () => void }> {
  const root = mkdtempSync(join(tmpdir(), 'vt-elections-'));
  const token = join(root, 'a.token');
  writeFileSync(token, `${bytesToHex(new Uint8Array(32).fill(7))}\n`, { mode: 0o600 });
  chmodSync(token, 0o600);
  const d = await officer(join(root, 'run', 'cosys-officer', 'officer'));
  const net = String(
    (await result(d, 'found', { name: 'River Town', tokenFile: token })).networkHash,
  );
  return { d, token, net, done: () => rmSync(root, { recursive: true, force: true }) };
}

const RELAY =
  '/dns4/relay.example/tcp/4001/p2p/12D3KooWDpJ7As7BWAwRMfu1VU2WCqNjvq387JEYKDBj4kx6nXTN';

test('revise-user writes a user record that supersedes the live one, and admin reads the new name', async () => {
  const { d, token, net, done } = await founded();
  try {
    expect(await code(d, 'revise-user', { network: net })).toBe('name-required');
    expect(await code(d, 'revise-user', { network: net, name: 'Asha K' })).toBe('token-absent');
    const before = await d.peer.storage.log();
    expect(
      await result(d, 'revise-user', { network: net, name: 'Asha K', tokenFile: token }),
    ).toMatchObject({ name: 'Asha K', signatures: 1 });
    const log = await d.peer.storage.log();
    expect(log.length).toBe(before.length + 1);
    const k = log.find((r) => r.concept === key(USER_KEY));
    const directory = new Directory();
    directory.add(k?.author ?? '', String((k?.body as { key?: unknown }).key), 'person');
    expect(
      validate(log.at(-1)!, PenLog.of(before), { concepts: authorityRegistry(), directory }),
    ).toBe('valid');
    const admin = await result(d, 'admin', { network: net });
    expect((admin.officers as { name: unknown }[])[0]?.name).toBe('Asha K');
  } finally {
    await d.stop('test');
    done();
  }
});
