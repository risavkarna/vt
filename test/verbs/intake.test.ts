/**
 * Track 3's second slice on one officer daemon: the bridge URL is an intake policy whose revisions
 * a replica validates in order, and enabling intake publishes the officer's encryption key once,
 * keeping its secret in a write-once 0600 file. The answers themselves are compared with
 * upstream's by the differential runner (`test/diff/`, script `intake`).
 */

import { chmodSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { bytesToHex } from '@cosys/crypto';
import { PenLog, type Rec } from '@cosys/meta';
import { expect, test } from 'vitest';

import { MemoryHub } from '../../src/boxes/courier';
import {
  INTAKE_POLICY,
  USER_ENCRYPTION_KEY,
  USER_KEY,
  authorityRegistry,
  key,
} from '../../src/concepts';
import type { Answer, Reply } from '../../src/ctl/protocol';
import { runDaemon, type Daemon } from '../../src/daemon/main';
import { handle } from '../../src/daemon/peer';
import { reviseIntakePolicy, validBridgeUrl } from '../../src/election/intake';
import { record } from '../../src/records';
import { Directory, Signer } from '../../src/signing';
import { validate } from '../../src/validation';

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

async function withAuthority(
  run: (d: Daemon, w: Answer, root: string) => Promise<void>,
): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'vt-intake-'));
  const token = join(root, 'a.token');
  writeFileSync(token, `${bytesToHex(new Uint8Array(32).fill(7))}\n`, { mode: 0o600 });
  chmodSync(token, 0o600);
  const d = await officer(join(root, 'run', 'cosys-officer', 'officer'));
  try {
    const network = String(
      (await result(d, 'found', { name: 'River Town', tokenFile: token })).networkHash,
    );
    const authority = String(
      (await result(d, 'authority-id', { networkHash: network })).authorityId8,
    );
    await run(d, { network, authority, tokenFile: token }, root);
  } finally {
    await d.stop('test');
    rmSync(root, { recursive: true, force: true });
  }
}

/** Every record, each once what it names is held, as a replica's door takes them. */
function replicaTakes(records: readonly Rec[]): readonly Rec[] {
  const k = records.find((r) => r.concept === key(USER_KEY));
  const directory = new Directory();
  directory.add(k?.author ?? '', String((k?.body as { key?: unknown }).key), 'person');
  let log = PenLog.empty();
  let waiting = [...records];
  for (let progress = true; progress && waiting.length > 0;) {
    progress = false;
    for (const r of waiting)
      if (validate(r, log, { concepts: authorityRegistry(), directory }) === 'valid') {
        log = log.append(r);
        progress = true;
      }
    waiting = waiting.filter((r) => !log.has(r.id));
  }
  return waiting;
}

test('the bridge URL is an intake policy whose revisions a replica validates', async () => {
  await withAuthority(async (d, w) => {
    expect(
      await result(d, 'bridge-config', { network: w.network, authority: w.authority }),
    ).toMatchObject({
      savedUrl: null,
      revision: 0,
    });
    await result(d, 'set-bridge-url', { ...w, url: 'https://bridge.example/api' });
    // The same URL again writes nothing.
    await result(d, 'set-bridge-url', { ...w, url: 'https://bridge.example/api' });
    expect(
      await result(d, 'set-bridge-url', {
        ...w,
        url: ' https://b2.example/x ',
        expectedRevision: '1',
      }),
    ).toMatchObject({
      outcome: 'saved',
      savedUrl: 'https://b2.example/x',
      revision: 2,
    });
    const records = PenLog.of(await d.peer.storage.log()).records();
    expect(records.filter((r) => r.concept === key(INTAKE_POLICY))).toHaveLength(2);
    expect(replicaTakes(records)).toEqual([]);
  });
});

test('a replica refuses a revision that skips one, and waits on an officer it does not hold', async () => {
  await withAuthority(async (d, w) => {
    const records = PenLog.of(await d.peer.storage.log()).records();
    const log = PenLog.of(records);
    const k = records.find((r) => r.concept === key(USER_KEY)) as Rec;
    const officerId = k.author;
    const authority = String(
      (records.find((r) => r.concept === 'authority@1')?.body as { id: string }).id,
    );
    const directory = new Directory();
    directory.add(officerId, String((k.body as { key: string }).key), 'person');
    const stranger = new Signer('u-stranger', 'person', new Uint8Array(32).fill(9));
    directory.add('u-stranger', stranger.key, 'person');
    const at = { concepts: authorityRegistry(), directory };
    const theirs = reviseIntakePolicy(
      'u-stranger',
      log,
      authority,
      { restBridgeUrl: 'https://b.example', reassociationMode: 'manual' },
      Date.now(),
    );
    expect(validate(stranger.sign(theirs), log, at)).toMatchObject({
      pending: expect.stringContaining('u-stranger is not held as a vrg officer'),
    });
    // The officer's own key, opened with its token, signs a revision 3 with no revision 2.
    const mine = new Signer(officerId, 'person', d.peer.vault.key(String(w.tokenFile)).secret);
    const first = reviseIntakePolicy(
      officerId,
      log,
      authority,
      { restBridgeUrl: 'https://b.example', reassociationMode: 'manual' },
      Date.now(),
    );
    const skipping = { ...first, body: { ...first.body, revision: 3 } };
    const resigned = mine.sign(
      record({
        concept: skipping.concept,
        author: skipping.author,
        stamp: skipping.stamp,
        entity: skipping.entity,
        refs: skipping.refs,
        body: skipping.body,
      }),
    );
    expect(validate(mine.sign(first), log, at)).toBe('valid');
    expect(validate(resigned, log, at)).toEqual({ refused: 'a first revision supersedes none' });
  });
});

test('enable-intake publishes the officer key once and keeps its secret in a 0600 file', async () => {
  await withAuthority(async (d, w) => {
    expect(await result(d, 'renew-intake-key', w)).toMatchObject({ intakeRenewal: 'no-local-key' });
    expect(await result(d, 'enable-intake', w)).toMatchObject({ state: 'enabled', changed: true });
    expect(await result(d, 'enable-intake', w)).toMatchObject({ state: 'enabled', changed: false });
    expect(await result(d, 'renew-intake-key', w)).toMatchObject({ intakeRenewal: 'not-needed' });
    const records = PenLog.of(await d.peer.storage.log()).records();
    expect(records.filter((r) => r.concept === key(USER_ENCRYPTION_KEY))).toHaveLength(1);
    expect(replicaTakes(records)).toEqual([]);
    expect(statSync(join(d.peer.vault.dir, 'intake', '0.key')).mode & 0o777).toBe(0o600);
    expect(validBridgeUrl('https://192.168.1.4/x')).toBe(false);
    expect(await code(d, 'set-bridge-url', { ...w, url: 'https://localhost/x' })).toBe(
      'url-invalid',
    );
  });
});
