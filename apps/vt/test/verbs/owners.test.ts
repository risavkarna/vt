/**
 * `owners`, `add-owner` and `remove-owner` on one officer daemon, with upstream's `removalBlock`
 * (`vote-cli/src/verbs/officer/dashboard-verbs.ts`, read at `1261a4c`): the last owner is never
 * removable, an owner never removes its own key, and a removal is by the last 8 characters.
 */

import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bytesToHex, generateSigningKey, signingPublicKey } from '@cosys/crypto';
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
const result = async (d: Daemon, verb: string, args: Answer = {}): Promise<Answer> => {
  const reply = await call(d, verb, args);
  if (!reply.body.ok) throw new Error(`${verb}: ${JSON.stringify(reply.body.error)}`);
  return reply.body.result;
};
const code = async (d: Daemon, verb: string, args: Answer = {}): Promise<unknown> => {
  const reply = await call(d, verb, args);
  return reply.body.ok ? 'answered' : (reply.body.error as { code?: unknown }).code;
};

/** Another owner's key: 32 bytes as base64url, upstream's `parseOwnerKey`. */
const otherKey = (): string => {
  const secret = generateSigningKey();
  try {
    return Buffer.from(signingPublicKey(secret)).toString('base64url');
  } finally {
    secret.fill(0);
  }
};

test('a removal keeps the last owner and refuses its own key, and the others go', async () => {
  const root = mkdtempSync(join(tmpdir(), 'vt-owners-'));
  const token = join(root, 'a.token');
  writeFileSync(token, `${bytesToHex(new Uint8Array(32).fill(7))}\n`, { mode: 0o600 });
  chmodSync(token, 0o600);
  const secrets = join(root, 'secrets');
  mkdirSync(secrets, { mode: 0o700 });
  const d = await officer(join(root, 'run', 'cosys-officer', 'officer'));
  try {
    await result(d, 'found', { name: 'River Town', tokenFile: token });
    const setup = await result(d, 'owner-setup');
    expect(setup).toMatchObject({ capabilityBefore: 'needs-owner-setup', ownerCount: 1 });
    const mine = String(
      (await result(d, 'owner-key', { keyFile: join(secrets, 'owner.pub') })).key8,
    );

    // One owner: only the last-owner block, which comes before any other.
    expect(await code(d, 'remove-owner', { owner: mine })).toBe('remove-owner-last-owner');

    // A second owner, from a 0600 file, as upstream's `add-owner` reads one.
    const other = otherKey();
    const file = join(secrets, 'other.pub');
    writeFileSync(file, `${other}\n`, { mode: 0o600 });
    expect(await result(d, 'add-owner', { keyFile: file, label: 'Second phone' })).toMatchObject({
      key8: other.slice(-8),
      added: true,
    });
    const listed = (await result(d, 'owners')) as { owners: { key8: string; removable: boolean }[] };
    expect(listed.owners.map((o) => o.key8)).toEqual([mine, other.slice(-8)]);
    expect(listed.owners.map((o) => o.removable)).toEqual([false, true]);

    // An owner never removes its own key: another owner does it.
    expect(await code(d, 'remove-owner', { owner: mine })).toBe('remove-owner-self');
    // The key it wants must be one it names, by the last 8 characters.
    expect(await code(d, 'remove-owner', { owner: 'zzzzzzzz' })).toBe('owner-unknown');
    expect(await code(d, 'remove-owner', { owner: 'short' })).toBe('owner-required');

    expect(await result(d, 'remove-owner', { owner: other.slice(-8) })).toMatchObject({
      key8: other.slice(-8),
      removed: true,
    });
    expect(((await result(d, 'owners')) as { owners: unknown[] }).owners).toHaveLength(1);
    // Removed once: the same tail is now unknown.
    expect(await code(d, 'remove-owner', { owner: other.slice(-8) })).toBe('owner-unknown');
  } finally {
    await d.stop('test');
    rmSync(root, { recursive: true, force: true });
  }
});
