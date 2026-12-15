/**
 * Plan 2.1's first slice on one officer daemon: what `found` writes, the officer's key under the
 * approval token, and the recent order `readback` shows. The answers themselves are compared with
 * upstream's by the differential runner (`test/diff/`); this file holds what the runner cannot see.
 */

import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { bytesToHex } from '@cosys/crypto';
import { PenLog, gen } from '@cosys/meta';
import { expect, test } from 'vitest';

import { MemoryHub } from '../../src/boxes/courier';
import { authorityRegistry, key, USER_KEY } from '../../src/concepts';
import type { Answer, Reply } from '../../src/ctl/protocol';
import { runDaemon, type Daemon } from '../../src/daemon/main';
import { handle } from '../../src/daemon/peer';
import { recentsOf, type RecentEvent } from '../../src/governance/recents';
import { Directory } from '../../src/signing';
import { validate } from '../../src/validation';
import { Vault } from '../../src/vault';
import { forAllAsync } from '../support/law';

const RELAY = '/ip4/127.0.0.1/tcp/1/p2p/relaytest';

async function officer(dir: string, hub: MemoryHub): Promise<Daemon> {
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
      relays: [RELAY],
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

function scratch(): {
  dir: string;
  token: (name: string, mode?: number) => string;
  done: () => void;
} {
  const root = mkdtempSync(join(tmpdir(), 'vt-officer-'));
  return {
    dir: join(root, 'run', 'cosys-officer', 'officer'),
    token: (name, mode = 0o600) => {
      const path = join(root, name);
      writeFileSync(path, `${bytesToHex(new Uint8Array(32).fill(name.length))}\n`, { mode });
      chmodSync(path, mode);
      return path;
    },
    done: () => rmSync(root, { recursive: true, force: true }),
  };
}

test("found writes a network's six founding records, each one a replica of the network validates", async () => {
  const s = scratch();
  const d = await officer(s.dir, new MemoryHub());
  try {
    const token = s.token('a.token');
    await result(d, 'found', { name: 'River Town', tokenFile: token });
    const records = PenLog.of(await d.peer.storage.log()).records();
    expect(records.map((r) => r.concept).sort()).toEqual(
      ['admin@1', 'authority@1', 'network@1', 'officer@1', 'user@1', 'user_key@1'].sort(),
    );
    // A replica that holds nothing else takes them in the order they name each other, knowing the
    // officer's key only from the key record it takes.
    const key0 = records.find((r) => r.concept === key(USER_KEY));
    const dir = new Directory();
    dir.add(key0?.author ?? '', String((key0?.body as { key?: unknown }).key), 'person');
    let log = PenLog.empty();
    let left = [...records];
    while (left.length > 0) {
      const next = left.find(
        (r) => validate(r, log, { concepts: authorityRegistry(), directory: dir }) === 'valid',
      );
      if (!next) throw new Error(`no record validates; left: ${left.map((r) => r.concept)}`);
      log = log.append(next);
      left = left.filter((r) => r !== next);
    }
  } finally {
    await d.stop('test');
    s.done();
  }
});

test('the officer key opens only with its first token, and its secret is in no answer and no store', async () => {
  const s = scratch();
  const d = await officer(s.dir, new MemoryHub());
  try {
    const good = s.token('good.token');
    const wrong = s.token('wrong-token.file');
    const loose = s.token('loose.token', 0o644);
    // A loose token file opens nothing, and makes no key.
    const refusedFirst = await call(d, 'found', { name: 'Hill', tokenFile: loose });
    expect(refusedFirst.body).toMatchObject({
      ok: false,
      error: {
        name: 'TokenSignerError',
        code: 'token-refused',
        message: expect.stringMatching(/provision\)$/),
      },
    });
    expect(d.peer.vault.publicKey()).toBeNull();
    const first = await result(d, 'found', { name: 'Hill', tokenFile: good });
    expect(d.peer.authPrompts).toBe(0);
    const before = (await d.peer.storage.log()).length;
    const refused = await call(d, 'found', { name: 'Lake', tokenFile: wrong });
    expect(refused.body).toMatchObject({
      ok: false,
      error: {
        name: 'TokenSignerError',
        code: 'token-refused',
        message: 'token signer refused (token-refused, hold)',
        chain: ['TokenSignerError', 'KeyVaultError'],
      },
    });
    // The prompt is counted though the token was wrong, as upstream counts it; nothing is written.
    expect(d.peer.authPrompts).toBe(1);
    expect((await d.peer.storage.log()).length).toBe(before);
    const second = await result(d, 'found', { name: 'Lake', tokenFile: good });
    expect(d.peer.authPrompts).toBe(2);
    // Law H7: the secret key is in no answer and no stored record.
    const secret = bytesToHex(new Vault(s.dir).key(good).secret);
    const seen = JSON.stringify([first, second, await d.peer.storage.log()]);
    expect(seen.includes(secret)).toBe(false);
    expect(readFileSync(join(s.dir, 'store.sqlite')).toString('hex').includes(secret)).toBe(false);
  } finally {
    await d.stop('test');
    s.done();
  }
});

test("the recent networks keep upstream's order across opens and a restart", async () => {
  const s = scratch();
  const hub = new MemoryHub();
  let d = await officer(s.dir, hub);
  try {
    const token = s.token('a.token');
    const a = String(
      (await result(d, 'found', { name: 'River Town', tokenFile: token })).networkHash,
    );
    const b = String((await result(d, 'found', { name: 'Hill', tokenFile: token })).networkHash);
    expect(d.peer.recentNetworks).toEqual([b, a]);
    await result(d, 'network', { network: a });
    expect(d.peer.recentNetworks).toEqual([a, b]);
    await result(d, 'admin', { network: b });
    expect(d.peer.recentNetworks).toEqual([b, a]);
    await d.stop('test');
    // A boot reopens each known network in turn, as upstream's does: the list comes back reversed.
    d = await officer(s.dir, hub);
    expect(d.peer.recentNetworks).toEqual([a, b]);
    expect(await result(d, 'authority-id', { networkHash: b })).toMatchObject({ count: 1 });
    expect(d.peer.recentNetworks).toEqual([b, a]);
  } finally {
    await d.stop('test');
    s.done();
  }
});

test('the recent order is a fold: replaying any events from their log gives the same list', async () => {
  const hashes = ['a', 'b', 'c', 'd'];
  const event = (rand: () => number): RecentEvent => {
    const pick = rand();
    const h = gen.pick(hashes)(rand);
    return pick < 0.4 ? { add: h } : pick < 0.85 ? { open: h } : { boot: true };
  };
  await forAllAsync(
    'recents fold',
    gen.array(event, 30),
    async (events) => {
      const list = recentsOf(events);
      // Opening never drops a network, and the front is the one opened last if no boot came after.
      const last = events.length > 0 ? events[events.length - 1] : undefined;
      const known = new Set(
        events.flatMap((e) => ('add' in e ? [e.add] : 'open' in e ? [e.open] : [])),
      );
      if (!last) return list.length === 0;
      if ('open' in last && list[0] !== last.open) return false;
      return [...known].every((h) => list.includes(h));
    },
    { seed: 21, runs: 200 },
  );
  // Upstream's two observed cases: found then found, and a boot after them.
  expect(recentsOf([{ add: 'a' }, { open: 'a' }, { add: 'b' }, { open: 'b' }])).toEqual(['b', 'a']);
  expect(
    recentsOf([{ add: 'a' }, { open: 'a' }, { add: 'b' }, { open: 'b' }, { boot: true }]),
  ).toEqual(['a', 'b']);
});

test("each refusal is upstream's, word for word, as its probe recorded them", async () => {
  const s = scratch();
  const d = await officer(s.dir, new MemoryHub());
  const refusal = (name: string, code: string, message: string): unknown => ({
    ok: false,
    error: { name, code, message, chain: [name] },
  });
  const nve = (code: string, arg?: string): unknown =>
    refusal('NetworkVerbError', code, `officer verb refused (${code}${arg ? ` ${arg}` : ''})`);
  const vr = (code: string): unknown =>
    refusal('VerbRefusal', code, `officer verb refused (${code})`);
  try {
    const token = s.token('a.token');
    const unknown = '0'.repeat(32);
    const cases: [string, Answer, unknown][] = [
      ['network', { network: unknown }, vr('network-unknown')],
      ['admin', { network: unknown }, vr('network-unknown')],
      ['authority-id', { networkHash: unknown }, nve('network-unknown')],
      ['found', {}, nve('bad-arg', 'name')],
      ['found', { name: 'River Town' }, nve('token-required')],
      ['found', { name: 'River Town', tokenFile: token, x: '1' }, nve('unknown-arg')],
      ['found', { name: '!bad', tokenFile: token }, nve('bad-arg', 'name')],
      [
        'found',
        { name: 'River Town', electionType: 'weird', tokenFile: token },
        nve('bad-arg', 'electionType'),
      ],
      ['network', { network: unknown, x: '1' }, vr('bad-arg')],
      ['network', {}, vr('bad-network-hash')],
      ['admin', { network: 'abc' }, vr('bad-network-hash')],
      ['authority-id', {}, nve('bad-arg', 'networkHash')],
      ['authority-id', { networkHash: true }, nve('bad-arg', 'networkHash')],
    ];
    for (const [verb, args, want] of cases)
      expect((await call(d, verb, args)).body, `${verb} ${JSON.stringify(args)}`).toMatchObject(
        want as object,
      );
  } finally {
    await d.stop('test');
    s.done();
  }
});
