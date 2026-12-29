/**
 * `readArgs` on values that start with a dash (deviation X15): the value of the flag before them,
 * while short options and dash words where no value is expected stay refused. The last test revokes
 * a pairing whose nonce starts with a dash through the real command line and control endpoint.
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { bytesToHex } from '@cosys/crypto';
import { expect, test } from 'vitest';

import { MemoryHub } from '../../src/boxes/courier';
import { readArgs } from '../../src/cli/args';
import { runCli } from '../../src/cli/cli';
import { EXIT, type ExitCode } from '../../src/ctl/protocol';
import { runDaemon } from '../../src/daemon/main';
import { userIdOf } from '../../src/governance/found';
import { PAIRING_LIFETIME_MS, PairedBrowsers, canonical } from '../../src/governance/pairing';

const NONCE = '-abc-DEF_ghi--JKL0mn1w';

const argsOf = (...words: string[]): unknown => {
  const p = readArgs(words);
  return p.ok ? p.args : p.reason;
};

test('a value that starts with one dash belongs to the flag before it', () => {
  expect(argsOf('--nonce', NONCE)).toEqual({ nonce: NONCE });
  expect(argsOf(`--nonce=${NONCE}`)).toEqual({ nonce: NONCE });
  // A dash inside the value does not end the options, and later flags are still read.
  expect(argsOf('--nonce', NONCE, '--token-file', '/t')).toEqual({ nonce: NONCE, tokenFile: '/t' });
  expect(argsOf('--x', '-ab', '--x', '-c=d')).toEqual({ x: ['-ab', '-c=d'] });
  const p = readArgs(['--peer', '--dir', '--json', '--nonce', NONCE]);
  expect(p).toEqual({ ok: true, control: { peer: '--dir', json: true }, args: { nonce: NONCE } });
});

test('short options, and dash words where no value is expected, are refused as before', () => {
  expect(argsOf('-n')).toBe('short-option');
  expect(argsOf('-abc')).toBe('short-option');
  expect(argsOf('--yes', '-n')).toBe('short-option');
  expect(argsOf('--json', '-abc')).toBe('short-option');
  expect(argsOf('--no-x', '-abc')).toBe('short-option');
  expect(argsOf('--x', '1', '-abc')).toBe('short-option');
  expect(argsOf('--x=1', '-abc')).toBe('short-option');
  // Two dashes are a flag, never a value.
  expect(argsOf('--yes', '--other')).toEqual({ yes: true, other: true });
  expect(argsOf('--', '--x', '-abc')).toBe('positional');
});

test('revoke-browser revokes a pairing whose nonce starts with a dash', async () => {
  const root = mkdtempSync(join(tmpdir(), 'vt-args-'));
  const token = join(root, 'a.token');
  writeFileSync(token, `${bytesToHex(new Uint8Array(32).fill(7))}\n`, { mode: 0o600 });
  const dir = join(root, 'run', 'cosys-officer', 'officer');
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
  const vt = async (verb: string, ...flags: string[]): Promise<[ExitCode, string]> => {
    let text = '';
    const io = { out: (t: string) => void (text += t), err: (t: string) => void (text += t) };
    return [await runCli(['officer', verb, '--peer', dir, ...flags], io), text];
  };
  try {
    const [founded, answer] = await vt('found', '--name', 'River Town', '--token-file', token);
    expect(founded, answer).toBe(EXIT.PASS);
    const networkHash = d.peer.recentNetworks[0]!;
    const now = Date.now();
    new PairedBrowsers(dirname(d.peer.secretsDir)).record({
      nonce: NONCE,
      userId: userIdOf(d.peer.vault.publicKey()!),
      networkHash,
      inviteKey: 'k1',
      mintedAt: now,
      expiresAt: canonical(now + PAIRING_LIFETIME_MS),
      label: null,
    });
    const net = ['--network', networkHash];
    const [code, text] = await vt('revoke-browser', ...net, '--nonce', NONCE, '--token-file', token);
    expect(code, text).toBe(EXIT.PASS);
    expect(JSON.parse(text)).toMatchObject({ nonce: NONCE, outcome: 'removal-pending' });
    const [, listed] = await vt('paired-browsers', ...net);
    expect(JSON.parse(listed)).toMatchObject({
      browsers: [{ nonce: NONCE, state: 'removal-pending' }],
    });
  } finally {
    await d.stop('test');
    rmSync(root, { recursive: true, force: true });
  }
});
