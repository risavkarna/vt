/**
 * Keyholder `join`, `accept` and `decline` between an officer daemon and a keyholder daemon.
 */

import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { bytesToHex } from '@cosys/crypto';
import { PenLog } from '@cosys/meta';
import { expect, test } from 'vitest';

import { MemoryHub } from '../../src/boxes/courier';
import { memoryStorage } from '../../src/boxes/storage';
import { Cadre } from '../../src/cadre';
import { sharedRegistry } from '../../src/concepts';
import type { Answer, Reply } from '../../src/ctl/protocol';
import { runDaemon, type Daemon } from '../../src/daemon/main';
import { handle } from '../../src/daemon/peer';
import {
  VOTER_INVITE_LIFETIME_MS,
  decodeJoinCode,
  encodeJoinCode,
  foundingOf,
  type JoinCode,
} from '../../src/governance/join-code';

const RELAY = '/ip4/127.0.0.1/tcp/1/p2p/relaytest';

async function daemon(hub: MemoryHub, role: 'officer' | 'keyholder', dir: string): Promise<Daemon> {
  const d = await runDaemon(
    {
      role,
      label: role === 'officer' ? 'officer' : 'kh-a',
      party: 'cosys-join',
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
      relays: [RELAY],
    },
  );
  if (!d) throw new Error(`the ${role} did not boot`);
  return d;
}

const call = (d: Daemon, verb: string, args: Answer = {}): Promise<Reply> =>
  handle(d.peer, d.registry, d.peer.info.role, verb, args);
const result = async (d: Daemon, verb: string, args: Answer = {}): Promise<Answer> => {
  const reply = await call(d, verb, args);
  if (!reply.body.ok) throw new Error(`${verb}: ${JSON.stringify(reply.body.error)}`);
  return reply.body.result;
};
const code = async (d: Daemon, verb: string, args: Answer): Promise<unknown> => {
  const reply = await call(d, verb, args);
  return reply.body.ok ? 'answered' : (reply.body.error as { code?: unknown }).code;
};

/** A private file, 0600, as a person writes one. */

/** A private file, 0600, as a person writes one. */
const privately = (path: string, text: string): string => {
  writeFileSync(path, `${text}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
  return path;
};

test('a keyholder joins, declines one seat and accepts another, each answer a record its replica takes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'vt-seat-'));
  const secrets = join(root, 'secrets');
  mkdirSync(secrets, { mode: 0o700 });
  const token = privately(join(root, 'a.token'), bytesToHex(new Uint8Array(32).fill(7)));
  const khToken = privately(join(root, 'k.token'), bytesToHex(new Uint8Array(32).fill(9)));
  const hub = new MemoryHub();
  const officer = await daemon(hub, 'officer', join(root, 'officer'));
  const kh = await daemon(hub, 'keyholder', join(root, 'kh-a'));
  try {
    const networkHash = String(
      (await result(officer, 'found', { name: 'River Town', tokenFile: token })).networkHash,
    );
    const codeFile = join(secrets, 'code');
    const fingerprintFile = join(secrets, 'fp');
    await result(officer, 'mint', { networkHash, codeFile, fingerprintFile });
    const { electionId } = await result(officer, 'create-election', {
      network: networkHash,
      tokenFile: token,
    });
    const a = await result(officer, 'invite-keyholder', {
      network: networkHash,
      election: electionId,
      name: 'kh-a',
      tokenFile: token,
    });
    const b = await result(officer, 'invite-keyholder', {
      network: networkHash,
      election: electionId,
      name: 'kh-b',
      tokenFile: token,
    });
    expect(
      await code(officer, 'join', {
        codeFile,
        expectFingerprintFile: fingerprintFile,
        networkHash,
        expectName: 'River Town',
        tokenFile: token,
      }),
    ).toBe('join-founder-cannot-join');
    expect(
      await result(kh, 'join', {
        codeFile,
        expectFingerprintFile: fingerprintFile,
        networkHash,
        expectName: 'River Town',
        tokenFile: khToken,
      }),
    ).toMatchObject({ outcome: 'joined', admittedVia: 'redeemed' });
    expect(
      await result(kh, 'decline', { network: networkHash, shareFile: String(b.shareFile) }),
    ).toMatchObject({ declined: true });
    expect(
      await code(kh, 'decline', { network: networkHash, shareFile: String(b.shareFile) }),
    ).toBe('already-answered');
    expect(await code(kh, 'accept', { network: networkHash, shareFile: String(a.shareFile) })).toBe(
      'auth-denied',
    );
    expect(
      await result(kh, 'accept', {
        network: networkHash,
        shareFile: String(a.shareFile),
        tokenFile: khToken,
      }),
    ).toMatchObject({ accepted: true, attempts: 1 });
    expect(
      await code(kh, 'accept', {
        network: networkHash,
        shareFile: String(a.shareFile),
        tokenFile: khToken,
      }),
    ).toBe('already-answered');
    expect((await kh.peer.storage.log()).length).toBeGreaterThan(0);
    void PenLog;
    void readFileSync;
    void readdirSync;
    void rmSync;
  } finally {
    await officer.stop('test');
    await kh.stop('test');
    rmSync(root, { recursive: true, force: true });
  }
});
