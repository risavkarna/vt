/**
 * Join bench: where a voter's join goes as the network grows, split into transfer (the officer's
 * bundles reaching the joiner), door (the checks) and append (the store), on in-process daemons
 * over one courier hub.
 *
 * An officer founds a network, creates an election and opens intake; then N voters each join with
 * the one voter code, register and run the association ceremony, so every voter's paperwork is in
 * the officer's log before the next voter joins. Each join writes one timing line
 * (`VT_JOIN_TIMING`); the bench prints them by join.
 *
 *   npx tsx scripts/join-bench.ts 32
 *
 * @module
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';

import { bytesToHex } from '@cosys/crypto';
import type { Rec } from '@cosys/meta';

import { MemoryHub } from '../src/boxes/courier';
import { runCli, type Caller } from '../src/cli/cli';
import type { Role } from '../src/ctl/protocol';
import { handle } from '../src/daemon/peer';
import { runDaemon, type Daemon } from '../src/daemon/main';

const RELAY = '/ip4/127.0.0.1/tcp/1/p2p/relaytest';
const N = Number(process.argv[2] ?? 16);
const root = mkdtempSync(join(tmpdir(), 'vt-join-bench-'));
const timings = join(root, 'timing.jsonl');
process.env.VT_JOIN_TIMING = timings;
const hub = new MemoryHub();
const daemons = new Map<string, Daemon>();

const call: Caller = async (dir, role, verb, args) => {
  const d = daemons.get(dir);
  if (!d) throw new Error(`no daemon at ${dir}`);
  return handle(d.peer, d.registry, role, verb, args);
};

async function boot(role: Role, label: string): Promise<string> {
  const dir = join(root, label);
  const d = await runDaemon(
    {
      role,
      label,
      party: 'cosys-join-bench',
      peerDir: dir,
      relayEnv: join(dir, 'relay.env'),
      posture: 'test',
      acceptTokenAttestations: true,
      relayReadyMs: 5000,
    },
    {
      out: () => {},
      exit: () => {},
      courier: (party: string, on: (r: Rec) => void | Promise<void>) => hub.join(party, on),
      relays: [RELAY],
    },
  );
  if (!d) throw new Error(`${label} did not boot`);
  daemons.set(dir, d);
  return dir;
}

type Answer = Record<string, unknown>;
async function cli(role: Role, dir: string, verb: string, ...flags: string[]): Promise<Answer> {
  let out = '';
  let err = '';
  const exit = await runCli(
    [role, verb, '--peer', dir, ...flags, '--json'],
    { out: (t) => void (out += t), err: (t) => void (err += t) },
    { call },
  );
  if (exit !== 0)
    throw new Error(`${role} ${verb}: exit ${String(exit)} ${err.trim()} ${out.trim()}`);
  const line = out.trim().split('\n').pop() ?? '{}';
  return ((JSON.parse(line) as { result?: Answer }).result ?? {}) as Answer;
}

const file = (name: string, text: string): string => {
  const path = join(root, 'secrets', name);
  writeFileSync(path, `${text}\n`, { mode: 0o600 });
  return path;
};

async function main(): Promise<void> {
  mkdirSync(join(root, 'secrets'), { mode: 0o700 });
  const token = file('officer.token', bytesToHex(new Uint8Array(32).fill(7)));
  const t = ['--token-file', token];
  const officer = await boot('officer', 'officer');
  const founded = await cli('officer', officer, 'found', '--name', 'River Town', ...t);
  const net = String(founded.networkHash);
  const authority = String(
    (await cli('officer', officer, 'authority-id', '--network-hash', net)).authorityId8,
  );
  const n = ['--network', net];
  const at = [...n, '--authority', authority];
  const election = String(
    (await cli('officer', officer, 'create-election', ...n, ...t, '--lead-ms', '86400000'))
      .electionId,
  );
  await cli('officer', officer, 'enable-intake', ...at, ...t);
  const code = join(root, 'secrets', 'code');
  await cli(
    'officer',
    officer,
    'mint',
    '--network-hash',
    net,
    '--code-file',
    code,
    '--fingerprint-file',
    join(root, 'secrets', 'fp'),
  );
  const registrant = file(
    'registrant.json',
    JSON.stringify({
      firstName: 'Asha',
      lastName: 'Rai',
      dob: '1990-01-01',
      email: 'asha@example.org',
      phone: '9800000000',
      addressLine1: 'Ward 4',
      addressLine2: '',
      addressLine3: '',
      party: '',
    }),
  );
  const wall: number[] = [];
  for (let i = 0; i < N; i++) {
    const label = `v${String(i)}`;
    const dir = await boot('voter', label);
    const vt = [
      '--token-file',
      file(`${label}.token`, bytesToHex(new Uint8Array(32).fill(i + 20))),
    ];
    const began = performance.now();
    await cli('voter', dir, 'join', '--code-file', code, ...vt);
    wall.push(performance.now() - began);
    await cli(
      'voter',
      dir,
      'register',
      ...n,
      '--registrant-file',
      registrant,
      '--election',
      election,
      ...vt,
    );
    await cli('voter', dir, 'stage-association', ...n, ...vt);
    await cli('officer', officer, 'peer-sync', ...at, ...t);
    const rows = (await cli('officer', officer, 'registrations', ...at)).rows as Answer[];
    const pending = rows.find((r) => r.status === 'pending') ?? rows.at(-1);
    await cli(
      'officer',
      officer,
      'approve',
      ...at,
      '--request',
      String(pending?.requestId),
      '--checklist',
      'id',
      ...t,
    );
    await cli('officer', officer, 'peer-sync', ...at, ...t);
    await cli('voter', dir, 'answer-challenge', ...n, ...vt, '--wait-ms', '5000');
    await cli('officer', officer, 'peer-sync', ...at, ...t);
    await cli('voter', dir, 'read-decision', ...n, '--wait-for', 'registered', '--wait-ms', '5000');
  }
  const rows = readFileSync(timings, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as Record<string, number>);
  const officerLog = await daemons.get(officer)?.peer.storage.log();
  console.log(`officer log: ${String(officerLog?.length)} records after ${String(N)} voters`);
  console.log('join  records  transfer ms  door ms  append ms  join ms  wall ms');
  rows.forEach((r, i) => {
    if (i % Math.max(1, Math.floor(N / 8)) !== 0 && i !== rows.length - 1) return;
    console.log(
      [
        String(i + 1).padStart(4),
        String(r.records).padStart(8),
        (r.transferMs ?? 0).toFixed(1).padStart(12),
        (r.doorMs ?? 0).toFixed(2).padStart(8),
        (r.appendMs ?? 0).toFixed(2).padStart(10),
        (r.joinMs ?? 0).toFixed(1).padStart(8),
        (wall[i] ?? 0).toFixed(1).padStart(8),
      ].join(' '),
    );
  });
  for (const d of daemons.values()) await d.stop('bench');
  rmSync(root, { recursive: true, force: true });
}

void main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
