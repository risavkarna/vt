/**
 * Officer `mint` and voter `join` (deviation X8, ADR-0010's amendment on joining): the code's wire
 * form refuses any change, a voter joins through the officer's peer and holds the network only when
 * its founding records hash to the code's digest, and a pass admits no one once it has run out.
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

async function daemon(hub: MemoryHub, role: 'officer' | 'voter', dir: string): Promise<Daemon> {
  const d = await runDaemon(
    {
      role,
      label: role === 'officer' ? 'officer' : 'v1',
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
const privately = (path: string, text: string): string => {
  writeFileSync(path, `${text}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
  return path;
};

test('a join code refuses any change to its text', () => {
  const c: JoinCode = {
    v: 2,
    network: 'n-1',
    networkHash: 'a'.repeat(32),
    name: 'River Town',
    digest: 'b'.repeat(64),
    founder: { user: 'c'.repeat(32), key: 'd'.repeat(64) },
    invitation: { key: 'e'.repeat(64), secret: 'f'.repeat(64), expiresAt: 1, uses: 1000 },
    members: [`${RELAY}/p2p-circuit/p2p/officer12`],
  };
  const text = encodeJoinCode(c);
  const back = decodeJoinCode(text);
  expect(back).toEqual({ ok: true, code: c, fingerprint: 'bbbb bbbb bbbb bbbb' });
  // Whitespace a person pasted is not part of the code.
  expect(decodeJoinCode(`${text.slice(0, 20)}\n ${text.slice(20)}`).ok).toBe(true);
  for (const bad of [
    text.replace('cosysjoin2.', 'cosysjoin3.'),
    `${text}!`,
    encodeJoinCode({ ...c, v: 1 as 2 }),
    encodeJoinCode({ ...c, members: [] }),
    encodeJoinCode({ ...c, digest: 'short' }),
    encodeJoinCode({ ...c, extra: 1 } as JoinCode),
    'not a code',
  ])
    expect(decodeJoinCode(bad).ok).toBe(false);
});

test('a voter joins through the officer and holds the network its code anchors', async () => {
  const root = mkdtempSync(join(tmpdir(), 'vt-join-'));
  const secrets = join(root, 'secrets');
  mkdirSync(secrets, { mode: 0o700 });
  const token = privately(join(root, 'a.token'), bytesToHex(new Uint8Array(32).fill(7)));
  const hub = new MemoryHub();
  const officer = await daemon(hub, 'officer', join(root, 'officer'));
  const voter = await daemon(hub, 'voter', join(root, 'v1'));
  try {
    const networkHash = String(
      (await result(officer, 'found', { name: 'River Town', tokenFile: token })).networkHash,
    );
    const codeFile = join(secrets, 'code');
    const fingerprintFile = join(secrets, 'fp');
    expect(await result(officer, 'mint', { networkHash, codeFile, fingerprintFile })).toMatchObject(
      { v: 2, members: 1, memberAddrsCircuitOnly: true, fingerprintEqual: true },
    );
    // A secret is written once, and never inside the repository.
    expect(await code(officer, 'mint', { networkHash, codeFile, fingerprintFile })).toBe(
      'secret-file-exists',
    );

    const joined = await result(voter, 'join', {
      codeFile,
      expectFingerprintFile: fingerprintFile,
      tokenFile: token,
    });
    expect(joined).toMatchObject({ joined: true, networkHash, outcome: 'joined', steps: 4 });
    const officerLog = PenLog.of(await officer.peer.storage.log());
    const network = officerLog.records().find((r) => r.concept.startsWith('network@'));
    const founding = foundingOf(officerLog.records(), String((network?.body as Answer).id));
    const voterLog = PenLog.of(await voter.peer.storage.log());
    expect(founding.length).toBe(6);
    for (const r of founding) expect(voterLog.get(r.id)).toBeDefined();
    expect(voter.peer.recentNetworks).toEqual([networkHash]);
    expect(readdirSync(join(root, 'officer', 'cadre', 'members', networkHash))).toHaveLength(1);
    // Joined already: no token is read, and the officer is not asked.
    expect(await result(voter, 'join', { codeFile })).toMatchObject({
      outcome: 'already-joined',
      admittedVia: 'already-member',
      steps: 3,
    });

    // A code whose anchor is not the network's: the voter takes nothing.
    const decoded = decodeJoinCode(readFileSync(codeFile, 'utf8').trim());
    if (!decoded.ok) throw new Error('the code did not decode');
    const second = await daemon(hub, 'voter', join(root, 'v2'));
    try {
      const forged = privately(
        join(secrets, 'forged'),
        encodeJoinCode({ ...decoded.code, digest: '0'.repeat(64) }),
      );
      expect(await code(second, 'join', { codeFile: forged, tokenFile: token })).toBe(
        'join-anchor-mismatch',
      );
      expect(await second.peer.storage.log()).toEqual([]);
      // A pass the officer never minted admits no one.
      const unknown = privately(
        join(secrets, 'unknown'),
        encodeJoinCode({
          ...decoded.code,
          invitation: { ...decoded.code.invitation, key: '1'.repeat(64) },
        }),
      );
      expect(await code(second, 'join', { codeFile: unknown, tokenFile: token })).toBe(
        'join-invitation-invalid',
      );
    } finally {
      await second.stop('test');
    }
  } finally {
    await voter.stop('test');
    await officer.stop('test');
    rmSync(root, { recursive: true, force: true });
  }
});

test('a pass admits no one once it has run out', async () => {
  const root = mkdtempSync(join(tmpdir(), 'vt-pass-'));
  let now = 1_000;
  const hub = new MemoryHub();
  const officer = new Cadre(join(root, 'officer'), memoryStorage(), sharedRegistry, () => now);
  const voter = new Cadre(join(root, 'voter'), memoryStorage(), sharedRegistry, () => now);
  officer.courier = hub.join('officer12', async (r) => void (await officer.take(r)));
  voter.courier = hub.join('voter123', async (r) => void (await voter.take(r)));
  try {
    const pass = officer.mint('a'.repeat(32));
    expect(pass.expiresAt).toBe(1_000 + VOTER_INVITE_LIFETIME_MS);
    const c: JoinCode = {
      v: 2,
      network: 'n-1',
      networkHash: 'a'.repeat(32),
      name: 'River Town',
      digest: 'b'.repeat(64),
      founder: { user: 'c'.repeat(32), key: 'd'.repeat(64) },
      invitation: pass,
      members: [`${RELAY}/p2p-circuit/p2p/officer12`],
    };
    now = pass.expiresAt;
    expect(await voter.join(c, 'e'.repeat(32), 1000)).toEqual({
      ok: false,
      reason: 'invitation-expired',
    });
    // Another network's code with this pass is not this pass's.
    now = 2_000;
    expect(await voter.join({ ...c, networkHash: 'f'.repeat(32) }, 'e'.repeat(32), 1000)).toEqual({
      ok: false,
      reason: 'invitation-invalid',
    });
    // No member online: nothing is sent and nothing waits.
    expect(
      await voter.join(
        { ...c, members: [`${RELAY}/p2p-circuit/p2p/gone1234`] },
        'e'.repeat(32),
        1000,
      ),
    ).toEqual({ ok: false, reason: 'not-reachable' });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a pass counts the members it admitted, so a new pass admits past an old one’s uses', async () => {
  // Before 2026-12-17 a pass counted every member of the network against its uses, so once the
  // network held `VOTER_INVITE_USES` members no pass, however new, admitted anyone.
  const root = mkdtempSync(join(tmpdir(), 'vt-pass-'));
  const hub = new MemoryHub();
  const officer = new Cadre(join(root, 'officer'), memoryStorage(), sharedRegistry, () => 2_000);
  const a = new Cadre(join(root, 'a'), memoryStorage(), sharedRegistry, () => 2_000);
  const b = new Cadre(join(root, 'b'), memoryStorage(), sharedRegistry, () => 2_000);
  officer.courier = hub.join('officer12', async (r) => void (await officer.take(r)));
  a.courier = hub.join('voteraaa', async (r) => void (await a.take(r)));
  b.courier = hub.join('voterbbb', async (r) => void (await b.take(r)));
  const code = (invitation: JoinCode['invitation']): JoinCode => ({
    v: 2,
    network: 'n-1',
    networkHash: 'a'.repeat(32),
    name: 'River Town',
    digest: 'b'.repeat(64),
    founder: { user: 'c'.repeat(32), key: 'd'.repeat(64) },
    invitation,
    members: [`${RELAY}/p2p-circuit/p2p/officer12`],
  });
  try {
    const first = code(officer.mint('a'.repeat(32), 1));
    // Admitted: the join goes on to check the founding records, which this test has none of.
    expect(await a.join(first, 'e'.repeat(32), 1000)).toEqual({
      ok: false,
      reason: 'anchor-mismatch',
    });
    expect(await b.join(first, '1'.repeat(32), 1000)).toEqual({
      ok: false,
      reason: 'invitation-used',
    });
    const second = code(officer.mint('a'.repeat(32), 1));
    expect(await b.join(second, '1'.repeat(32), 1000)).toEqual({
      ok: false,
      reason: 'anchor-mismatch',
    });
    expect(officer.memberParty('a'.repeat(32), '1'.repeat(32))).toBe('voterbbb');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
