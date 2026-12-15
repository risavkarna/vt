/**
 * `user`, `add-key` and `revoke-key` on one officer daemon: a revoked key leaves the user's keys.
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

test('a revoked key leaves the user, and revoking it again is key-unknown', async () => {
  const { d, token, net, done } = await founded();
  try {
    const added = await result(d, 'add-key', { network: net, tokenFile: token });
    const tail = String(added.added);
    const keys = async (): Promise<unknown[]> =>
      ((await result(d, 'user', { network: net })).keys as { key8: unknown }[]).map((k) => k.key8);
    expect(await keys()).toContain(tail);
    expect(
      await result(d, 'revoke-key', { network: net, key: tail, tokenFile: token }),
    ).toMatchObject({ revoked: tail, signatures: 1 });
    expect(await keys()).not.toContain(tail);
    expect(await code(d, 'revoke-key', { network: net, key: tail, tokenFile: token })).toBe(
      'key-unknown',
    );
  } finally {
    await d.stop('test');
    done();
  }
});

test('user-history: the founder has no creation event, and each key added or revoked is one', async () => {
  const { d, token, net, done } = await founded();
  try {
    const events = async (): Promise<unknown[]> =>
      ((await result(d, 'user-history', { network: net })).events as { event: unknown }[]).map(
        (e) => e.event,
      );
    expect(await events()).toEqual([]);
    const added = await result(d, 'add-key', { network: net, tokenFile: token });
    expect(await events()).toEqual(['AK']);
    await result(d, 'revoke-key', { network: net, key: String(added.added), tokenFile: token });
    expect(await events()).toEqual(['RK', 'AK']);
  } finally {
    await d.stop('test');
    done();
  }
});

test('replace-signing-key is refused: a vt user id is the key it signs with (X11)', async () => {
  const { d, token, net, done } = await founded();
  try {
    const keys = async (): Promise<unknown> => (await result(d, 'user', { network: net })).keys;
    const before = await keys();
    expect(
      await code(d, 'replace-signing-key', { network: net, tokenFile: token }),
    ).toBe('signing-key-is-user-id');
    // Nothing was rewritten: the vault, the user and its keys are as they were.
    expect(await keys()).toEqual(before);
  } finally {
    await d.stop('test');
    done();
  }
});
