/**
 * Law C6 with two officers that share intake (ADR-0010, amendment of 2026-12-18; deviation X13):
 * each admits, approves and associates its own voters, and each ends holding every shared record
 * the other does, through its own door.
 *
 * Both officers are hubs. A hub waits to hand on what a member pushed before it acknowledges it; a
 * hub that also waited on the other officer's push waited on a hub waiting on it. On this in-process
 * hub nothing times out, so a run that waited so would not finish.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { bytesToHex } from '@cosys/crypto';
import type { Rec } from '@cosys/meta';
import { expect } from 'vitest';

import { MemoryHub } from '../../src/boxes/courier';
import { bundleRecords } from '../../src/bundles';
import { runCli, type Caller } from '../../src/cli/cli';
import { ASSOCIATION, REGISTRATION_REQUEST, key, sharedRegistry } from '../../src/concepts';
import type { Role } from '../../src/ctl/protocol';
import { handle } from '../../src/daemon/peer';
import { runDaemon, type Daemon } from '../../src/daemon/main';
import { userIdOf } from '../../src/governance/found';
import { Vault } from '../../src/vault';
import { keeps } from '../support/law';

const RELAY = '/ip4/127.0.0.1/tcp/1/p2p/relaytest';
type Answer = Record<string, unknown>;

keeps(
  'C6',
  'two officers that share intake each hold what the other does',
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'vt-cohort-'));
    mkdirSync(join(root, 'secrets'), { mode: 0o700 });
    const hub = new MemoryHub();
    const daemons = new Map<string, Daemon>();
    /** Every record sent, by who sent it. */
    const sent: [string, string][] = [];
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
          party: 'cosys-cohort',
          peerDir: dir,
          relayEnv: join(dir, 'relay.env'),
          posture: 'test',
          acceptTokenAttestations: true,
          relayReadyMs: 5000,
        },
        {
          out: () => {},
          exit: () => {},
          courier: (party: string, on: (r: Rec, from?: string) => void | Promise<void>) => {
            const box = hub.join(party, on);
            return {
              ...box,
              send: (to: string, r: Rec) => {
                for (const x of bundleRecords(r) ?? [r]) sent.push([label, x.id]);
                return box.send(to, r);
              },
            };
          },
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
    const shared = async (dir: string): Promise<Set<string>> =>
      new Set(
        ((await daemons.get(dir)?.peer.storage.log()) ?? [])
          .filter((r) => sharedRegistry().admits(r))
          .map((r) => r.id),
      );
    try {
      const t = tokenOf('officer', 7);
      const a = await boot('officer', 'officer-a');
      const net = String(
        (await cli('officer', a, 'found', '--name', 'River Town', ...t)).networkHash,
      );
      const authority = String(
        (await cli('officer', a, 'authority-id', '--network-hash', net)).authorityId8,
      );
      const n = ['--network', net];
      const at = [...n, '--authority', authority];
      const election = String(
        (await cli('officer', a, 'create-election', ...n, ...t, '--lead-ms', '86400000'))
          .electionId,
      );
      await cli('officer', a, 'enable-intake', ...at, ...t);
      const mint = async (dir: string, name: string): Promise<{ code: string; fp: string }> => {
        const code = join(root, 'secrets', `code-${name}`);
        const fp = join(root, 'secrets', `fp-${name}`);
        await cli(
          'officer',
          dir,
          'mint',
          '--network-hash',
          net,
          '--code-file',
          code,
          '--fingerprint-file',
          fp,
        );
        return { code, fp };
      };
      const codeA = await mint(a, 'a');

      // The second officer joins with the founder's code, accepts an officer invitation, is added
      // to the administration with the `vrg` scope, publishes its intake key and mints its own code.
      const share = join(root, 'secrets', 'b.share');
      await cli(
        'officer',
        a,
        'invite-officer',
        ...n,
        '--name',
        'Officer B',
        '--title',
        'Clerk',
        '--scopes',
        'vrg',
        '--share-file',
        share,
        ...t,
      );
      const b = await boot('officer', 'officer-b');
      const tb = tokenOf('officer-b', 8);
      await cli(
        'officer',
        b,
        'join',
        '--code-file',
        codeA.code,
        '--expect-fingerprint-file',
        codeA.fp,
        '--network-hash',
        net,
        '--expect-name',
        'River Town',
        '--user-name',
        'Officer B',
        ...tb,
      );
      await cli('officer', b, 'accept-invite', ...n, '--kind', 'officer', '--share-file', share);
      const pub = new Vault(b).publicKey();
      expect(pub).not.toBeNull();
      await cli(
        'officer',
        a,
        'propose-admin',
        ...n,
        '--add',
        userIdOf(pub ?? '').slice(0, 8),
        '--title',
        'Clerk',
        '--scopes',
        'vrg',
        '--delay-ms',
        '0',
        ...t,
      );
      await cli('officer', b, 'enable-intake', ...at, ...tb);
      const codeB = await mint(b, 'b');

      // One voter through each officer, registered and associated by that officer.
      const voter = async (
        label: string,
        fill: number,
        officer: string,
        tok: string[],
        code: string,
      ): Promise<void> => {
        const v = await boot('voter', label);
        const tv = tokenOf(label, fill);
        await cli('voter', v, 'join', '--code-file', code, ...tv);
        // A joiner's door takes everything the officer sent, the officers' acceptances too, and none
        // of it goes back to the officer (2026-12-30).
        const peer = daemons.get(v)?.peer;
        await peer?.replicate?.();
        expect(await peer?.storage.quarantined()).toEqual([]);
        const holds = new Set(((await peer?.storage.log()) ?? []).map((r) => r.id));
        const back = sent.filter(([by, id]) => by === label && holds.has(id));
        expect(holds.size).toBeGreaterThan(10);
        expect(back).toEqual([]);
        const registrant = file(
          `${label}.json`,
          JSON.stringify({
            firstName: 'Asha',
            lastName: label,
            dob: '1990-01-01',
            email: `${label}@example.org`,
            phone: `98000000${String(fill)}`,
            addressLine1: 'Ward 4',
            addressLine2: '',
            addressLine3: '',
            party: '',
          }),
        );
        const reg = await cli(
          'voter',
          v,
          'register',
          ...n,
          '--registrant-file',
          registrant,
          '--election',
          election,
          ...tv,
        );
        await cli('voter', v, 'stage-association', ...n, ...tv);
        await cli('officer', officer, 'peer-sync', ...at, ...tok);
        await cli(
          'officer',
          officer,
          'approve',
          ...at,
          '--request',
          String(reg.registrantId),
          '--checklist',
          'id',
          ...tok,
        );
        await cli('officer', officer, 'peer-sync', ...at, ...tok);
        await cli('voter', v, 'answer-challenge', ...n, ...tv, '--wait-ms', '5000');
        await cli('officer', officer, 'peer-sync', ...at, ...tok);
      };
      await voter('v1', 21, a, t, codeA.code);
      await voter('v2', 22, b, tb, codeB.code);
      // Hands round once more, so each holds what the other wrote last.
      await daemons.get(a)?.peer.replicate?.();
      await daemons.get(b)?.peer.replicate?.();

      const ofA = await shared(a);
      const ofB = await shared(b);
      expect([...ofA].filter((id) => !ofB.has(id))).toEqual([]);
      expect([...ofB].filter((id) => !ofA.has(id))).toEqual([]);
      // Both voters' requests and associations, at both officers.
      const log = (await daemons.get(b)?.peer.storage.log()) ?? [];
      expect(log.filter((r) => r.concept === key(REGISTRATION_REQUEST)).length).toBe(2);
      expect(log.filter((r) => r.concept === key(ASSOCIATION)).length).toBe(2);
      // An officer's own voters' records that arrive by replication before its peer-sync are set
      // aside at its door, as with one officer; its peer-sync takes them. Whatever either door set
      // aside is held in the end.
      for (const dir of [a, b]) {
        const q = (await daemons.get(dir)?.peer.storage.quarantined()) ?? [];
        const held = new Set(((await daemons.get(dir)?.peer.storage.log()) ?? []).map((r) => r.id));
        for (const x of q) expect(held.has(x.record.id), x.reason).toBe(true);
      }
    } finally {
      for (const d of daemons.values()) await d.stop('test-end');
      rmSync(root, { recursive: true, force: true });
    }
  },
  120_000,
);
