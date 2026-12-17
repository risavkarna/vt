/**
 * A voter's join transfer is complete before the voter stores the network: records arrive in
 * bundles, the officer's answer carries the count and digest of the whole shared set, and a
 * joiner that missed a bundle asks again for what it lacks instead of failing the anchor check.
 */

import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { bytesToHex } from '@cosys/crypto';
import type { Rec } from '@cosys/meta';
import { expect, test } from 'vitest';

import { BUNDLE, BUNDLE_MAX, bundleRecords } from '../../src/bundles';
import { MemoryHub, type CourierBox } from '../../src/boxes/courier';
import { ELECTION_PROPOSAL, key, sharedRegistry } from '../../src/concepts';
import type { Answer, Reply } from '../../src/ctl/protocol';
import { runDaemon, type Daemon } from '../../src/daemon/main';
import { handle } from '../../src/daemon/peer';
import { foundingOf } from '../../src/governance/join-code';
import { record } from '../../src/records';

const RELAY = '/ip4/127.0.0.1/tcp/1/p2p/relaytest';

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

const privately = (path: string, text: string): string => {
  writeFileSync(path, `${text}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
  return path;
};

async function daemon(
  courier: (party: string, on: (r: Rec) => void | Promise<void>) => CourierBox,
  role: 'officer' | 'voter',
  name: string,
  dir: string,
): Promise<Daemon> {
  const d = await runDaemon(
    {
      role,
      label: name,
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
      courier,
      relays: [RELAY],
    },
  );
  if (!d) throw new Error(`the ${role} did not boot`);
  return d;
}

/** A hub whose sends one test predicate can drop, reporting delivered as the relay would. */
function lossy(
  hub: MemoryHub,
  drop: (r: Rec) => boolean,
): {
  readonly courier: (party: string, on: (r: Rec) => void | Promise<void>) => CourierBox;
  readonly dropped: () => number;
} {
  let dropped = 0;
  return {
    courier: (party, on) => {
      const box = hub.join(party, on);
      return {
        ...box,
        send: async (to, record) => {
          if (drop(record)) {
            dropped += 1;
            return 'delivered';
          }
          return box.send(to, record);
        },
      };
    },
    dropped: () => dropped,
  };
}

test('a join whose first bundle is lost asks again and stores the whole network', async () => {
  const root = mkdtempSync(join(tmpdir(), 'vt-join-loss-'));
  const secrets = join(root, 'secrets');
  mkdirSync(secrets, { mode: 0o700 });
  const token = privately(join(root, 'a.token'), bytesToHex(new Uint8Array(32).fill(7)));
  const hub = new MemoryHub();
  // Only the first bundle is dropped, as a courier message lost on the way would be.
  let droppedOnce = false;
  const lossyHub = lossy(hub, (r) => {
    if (droppedOnce || r.concept !== BUNDLE) return false;
    droppedOnce = true;
    return true;
  });
  const officer = await daemon(lossyHub.courier, 'officer', 'officer', join(root, 'officer'));
  const voter = await daemon(lossyHub.courier, 'voter', 'v1', join(root, 'v1'));
  try {
    const networkHash = String(
      (await result(officer, 'found', { name: 'River Town', tokenFile: token })).networkHash,
    );
    const codeFile = join(secrets, 'code');
    const fingerprintFile = join(secrets, 'fp');
    await result(officer, 'mint', { networkHash, codeFile, fingerprintFile });
    const joined = await result(voter, 'join', {
      codeFile,
      expectFingerprintFile: fingerprintFile,
      tokenFile: token,
    });
    expect(joined).toMatchObject({
      joined: true,
      networkHash,
      outcome: 'joined',
      admittedVia: 'redeemed',
    });
    // The officer sent more than once: the first bundle was dropped, the second arrived.
    expect(lossyHub.dropped()).toBe(1);
    const officerLog = await officer.peer.storage.log();
    const network = officerLog.find((r) => r.concept.startsWith('network@'));
    const founding = foundingOf(officerLog, String((network?.body as Answer).id));
    const voterLog = await voter.peer.storage.log();
    expect(founding.length).toBe(6);
    for (const r of founding) expect(voterLog.some((x) => x.id === r.id)).toBe(true);
  } finally {
    await voter.stop('test');
    await officer.stop('test');
    rmSync(root, { recursive: true, force: true });
  }
});

test('a join that never receives a bundle refuses as incomplete, not anchor-mismatch', async () => {
  const root = mkdtempSync(join(tmpdir(), 'vt-join-empty-'));
  const secrets = join(root, 'secrets');
  mkdirSync(secrets, { mode: 0o700 });
  const token = privately(join(root, 'a.token'), bytesToHex(new Uint8Array(32).fill(9)));
  const hub = new MemoryHub();
  const lossyHub = lossy(hub, (r) => r.concept === BUNDLE);
  const officer = await daemon(lossyHub.courier, 'officer', 'officer', join(root, 'officer'));
  const voter = await daemon(lossyHub.courier, 'voter', 'v1', join(root, 'v1'));
  try {
    const networkHash = String(
      (await result(officer, 'found', { name: 'River Town', tokenFile: token })).networkHash,
    );
    const codeFile = join(secrets, 'code');
    const fingerprintFile = join(secrets, 'fp');
    await result(officer, 'mint', { networkHash, codeFile, fingerprintFile });
    expect(await code(voter, 'join', { codeFile, tokenFile: token })).toBe('join-incomplete');
    expect(await voter.peer.storage.log()).toEqual([]);
  } finally {
    await voter.stop('test');
    await officer.stop('test');
    rmSync(root, { recursive: true, force: true });
  }
});

test('twelve voters join through one code, each holding the same founding set', async () => {
  const root = mkdtempSync(join(tmpdir(), 'vt-join-many-'));
  const secrets = join(root, 'secrets');
  mkdirSync(secrets, { mode: 0o700 });
  const token = privately(join(root, 'a.token'), bytesToHex(new Uint8Array(32).fill(11)));
  const hub = new MemoryHub();
  const plain = (party: string, on: (r: Rec) => void | Promise<void>): CourierBox =>
    hub.join(party, on);
  const officer = await daemon(plain, 'officer', 'officer', join(root, 'officer'));
  const voters: Daemon[] = [];
  try {
    const networkHash = String(
      (await result(officer, 'found', { name: 'River Town', tokenFile: token })).networkHash,
    );
    const codeFile = join(secrets, 'code');
    const fingerprintFile = join(secrets, 'fp');
    await result(officer, 'mint', { networkHash, codeFile, fingerprintFile });
    for (let i = 0; i < 12; i++) {
      const dir = join(root, `v${String(i)}`);
      const d = await daemon(plain, 'voter', `v${String(i)}`, dir);
      voters.push(d);
      const t = privately(
        join(root, `v${String(i)}.token`),
        bytesToHex(new Uint8Array(32).fill(20 + i)),
      );
      const joined = await result(d, 'join', {
        codeFile,
        expectFingerprintFile: fingerprintFile,
        tokenFile: t,
      });
      expect(joined).toMatchObject({ joined: true, outcome: 'joined' });
    }
    const officerLog = await officer.peer.storage.log();
    const network = officerLog.find((r) => r.concept.startsWith('network@'));
    const founding = foundingOf(officerLog, String((network?.body as Answer).id));
    for (const d of voters) {
      const log = await d.peer.storage.log();
      expect(founding.every((r) => log.some((x) => x.id === r.id))).toBe(true);
    }
  } finally {
    for (const d of voters) await d.stop('test');
    await officer.stop('test');
    rmSync(root, { recursive: true, force: true });
  }
});

test('a join that lost its last bundle is sent only the ranges it lacks, not the whole set', async () => {
  const root = mkdtempSync(join(tmpdir(), 'vt-join-ranges-'));
  const secrets = join(root, 'secrets');
  mkdirSync(secrets, { mode: 0o700 });
  const token = privately(join(root, 'a.token'), bytesToHex(new Uint8Array(32).fill(13)));
  const hub = new MemoryHub();
  // Every bundle the officer sends is counted; the second of the first round is dropped.
  const sent: number[] = [];
  const lossyHub = lossy(hub, (r) => {
    const carried = bundleRecords(r);
    if (!carried) return false;
    sent.push(carried.length);
    return sent.length === 2;
  });
  const officer = await daemon(lossyHub.courier, 'officer', 'officer', join(root, 'officer'));
  const voter = await daemon(lossyHub.courier, 'voter', 'v1', join(root, 'v1'));
  try {
    const networkHash = String(
      (await result(officer, 'found', { name: 'River Town', tokenFile: token })).networkHash,
    );
    // Enough shared records for two bundles: proposals written straight to the officer's store.
    // They are unsigned, so the voter's door refuses them; the transfer is what is counted.
    for (let i = 0; i < BUNDLE_MAX + 60; i++)
      await officer.peer.storage.append(
        record({
          concept: key(ELECTION_PROPOSAL),
          author: 'filler',
          stamp: 1 + i,
          entity: `filler/${String(i)}`,
          body: { i },
        }),
      );
    const set = (await officer.peer.storage.log()).filter((r) => sharedRegistry().admits(r));
    const codeFile = join(secrets, 'code');
    const fingerprintFile = join(secrets, 'fp');
    await result(officer, 'mint', { networkHash, codeFile, fingerprintFile });
    const joined = await result(voter, 'join', { codeFile, tokenFile: token });
    expect(joined).toMatchObject({ joined: true, outcome: 'joined' });
    // Round one: two bundles, the whole set, the second lost. Round two: only the ranges holding
    // the lost records, far fewer than the set.
    expect(sent[0]! + sent[1]!).toBe(set.length);
    const resent = sent.slice(2).reduce((a, n) => a + n, 0);
    expect(resent).toBeGreaterThanOrEqual(sent[1]!);
    expect(resent).toBeLessThan(set.length / 2);
  } finally {
    await voter.stop('test');
    await officer.stop('test');
    rmSync(root, { recursive: true, force: true });
  }
});
