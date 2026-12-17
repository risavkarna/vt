/**
 * Law C6 with interest sets on the daemons (ADR-0010, amendment of 2026-12-17): an officer's peer
 * sends a joining voter its interest, and a voter that joins to audit every shared record.
 *
 * One officer, three voters over one courier hub. The first voter registers and passes the
 * association ceremony. The second joins plainly: it holds the public records and none of the first
 * voter's paperwork. The third joins with `--audit`: it holds every shared record the officer holds,
 * each through its doors (what the join's door sets aside, the arrival door admits), and later
 * records reach it in full too.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { bytesToHex } from '@cosys/crypto';
import { PenLog, type Rec } from '@cosys/meta';
import { expect } from 'vitest';

import { MemoryHub } from '../../src/boxes/courier';
import { runCli, type Caller } from '../../src/cli/cli';
import { REGISTRATION_REQUEST, key, sharedRegistry } from '../../src/concepts';
import type { Role } from '../../src/ctl/protocol';
import { handle } from '../../src/daemon/peer';
import { runDaemon, type Daemon } from '../../src/daemon/main';
import { networkByHash } from '../../src/verbs/officer';
import { indexAnswersAsLog } from '../support/ceremony-index';
import { keeps } from '../support/law';

const RELAY = '/ip4/127.0.0.1/tcp/1/p2p/relaytest';
type Answer = Record<string, unknown>;

keeps(
  'C6',
  'a joining voter receives its interest, and an auditor every shared record',
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'vt-interest-'));
    mkdirSync(join(root, 'secrets'), { mode: 0o700 });
    const hub = new MemoryHub();
    const daemons = new Map<string, Daemon>();
    const call: Caller = async (dir, role, verb, args) => {
      const d = daemons.get(dir);
      if (!d) throw new Error(`no daemon at ${dir}`);
      return handle(d.peer, d.registry, role, verb, args);
    };
    const boot = async (role: Role, label: string): Promise<string> => {
      const dir = join(root, label);
      const d = await runDaemon(
        {
          role,
          label,
          party: 'cosys-interest',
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
    };
    const cli = async (
      role: Role,
      dir: string,
      verb: string,
      ...flags: string[]
    ): Promise<Answer> => {
      let out = '';
      let err = '';
      const exit = await runCli(
        [role, verb, '--peer', dir, ...flags, '--json'],
        { out: (t) => void (out += t), err: (t) => void (err += t) },
        { call },
      );
      if (exit !== 0) throw new Error(`${role} ${verb}: ${err.trim()} ${out.trim()}`);
      return ((JSON.parse(out.trim().split('\n').pop() ?? '{}') as { result?: Answer }).result ??
        {}) as Answer;
    };
    const file = (name: string, text: string): string => {
      const path = join(root, 'secrets', name);
      writeFileSync(path, `${text}\n`, { mode: 0o600 });
      return path;
    };
    const tokenOf = (label: string, fill: number): string[] => [
      '--token-file',
      file(`${label}.token`, bytesToHex(new Uint8Array(32).fill(fill))),
    ];
    const shared = async (dir: string): Promise<Rec[]> =>
      ((await daemons.get(dir)?.peer.storage.log()) ?? []).filter((r) =>
        sharedRegistry().admits(r),
      );
    try {
      const t = tokenOf('officer', 7);
      const officer = await boot('officer', 'officer');
      const net = String(
        (await cli('officer', officer, 'found', '--name', 'River Town', ...t)).networkHash,
      );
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
      const fp = join(root, 'secrets', 'fp');
      await cli(
        'officer',
        officer,
        'mint',
        '--network-hash',
        net,
        '--code-file',
        code,
        '--fingerprint-file',
        fp,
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
      // The first voter registers: its paperwork is in the officer's log.
      const v1 = await boot('voter', 'v1');
      const t1 = tokenOf('v1', 21);
      await cli('voter', v1, 'join', '--code-file', code, ...t1);
      await cli(
        'voter',
        v1,
        'register',
        ...n,
        '--registrant-file',
        registrant,
        '--election',
        election,
        ...t1,
      );
      await cli('voter', v1, 'stage-association', ...n, ...t1);
      await cli('officer', officer, 'peer-sync', ...at, ...t);
      const rows = (await cli('officer', officer, 'registrations', ...at)).rows as Answer[];
      await cli(
        'officer',
        officer,
        'approve',
        ...at,
        '--request',
        String(rows.at(-1)?.requestId),
        '--checklist',
        'id',
        ...t,
      );
      await cli('officer', officer, 'peer-sync', ...at, ...t);
      await cli('voter', v1, 'answer-challenge', ...n, ...t1, '--wait-ms', '5000');
      await cli('officer', officer, 'peer-sync', ...at, ...t);
      // The officer's ceremony index answers as its whole log does, in any order it takes it in.
      const officerLog = (await daemons.get(officer)?.peer.storage.log()) ?? [];
      const network = networkByHash(PenLog.of(officerLog), net);
      const authorityId = String((network?.body as { authority?: unknown }).authority);
      for (const seed of [1, 2, 3, 4, 5]) indexAnswersAsLog(officerLog, authorityId, seed);
      const officerSet = await shared(officer);
      const paperwork = officerSet.filter((r) => r.concept === key(REGISTRATION_REQUEST));
      expect(paperwork.length).toBeGreaterThan(0);

      // A plain joiner: the public records, none of the first voter's paperwork.
      const v2 = await boot('voter', 'v2');
      await cli('voter', v2, 'join', '--code-file', code, ...tokenOf('v2', 22));
      const plain = new Set((await shared(v2)).map((r) => r.id));
      for (const r of paperwork) expect(plain.has(r.id)).toBe(false);
      expect(plain.size).toBeLessThan(officerSet.length);

      // An auditor: every shared record the officer holds, each through its door.
      const v3 = await boot('voter', 'v3');
      await cli('voter', v3, 'join', '--code-file', code, '--audit', 'true', ...tokenOf('v3', 23));
      const audited = new Set((await shared(v3)).map((r) => r.id));
      for (const r of officerSet) expect(audited.has(r.id), r.concept).toBe(true);
      // The join's own door knows only the network's user keys, so a voter's self-keyed requests
      // wait there and go on to the daemon's arrival door, which reads the key a request carries and
      // admits them: whatever the join door set aside is held in the end.
      const q = (await daemons.get(v3)?.peer.storage.quarantined()) ?? [];
      for (const x of q) expect(audited.has(x.record.id), x.reason).toBe(true);

      // Later records: the officer's next write reaches the auditor in full, the plain voter by interest.
      await cli('officer', officer, 'create-election', ...n, ...t, '--lead-ms', '86400000');
      await cli('officer', officer, 'peer-sync', ...at, ...t);
      const later = (await shared(officer)).filter((r) => !officerSet.some((x) => x.id === r.id));
      expect(later.length).toBeGreaterThan(0);
      const audited2 = new Set((await shared(v3)).map((r) => r.id));
      for (const r of later) expect(audited2.has(r.id), r.concept).toBe(true);
    } finally {
      for (const d of daemons.values()) await d.stop('test');
      rmSync(root, { recursive: true, force: true });
    }
  },
  120_000,
);
