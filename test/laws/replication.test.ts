/**
 * Law C6 (plan 2.2): what a peer writes of a network's shared records reaches every peer of that
 * network, through an officer's peer when the writer is a member, and nothing else travels.
 *
 * An officer's daemon founds a network and mints a pass; a keyholder's and a voter's daemon join.
 * Then the officer writes (an election, two seat invitations) and the keyholder writes (a seat's
 * answer). After the calls return, every peer holds the same shared records, each checked by the
 * receiver's own door, and the officer's private drafts are on no other peer.
 */

import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { bytesToHex } from '@cosys/crypto';
import { expect } from 'vitest';

import { MemoryHub } from '../../src/boxes/courier';
import { sharedRegistry } from '../../src/concepts';
import type { Answer, Reply, Role } from '../../src/ctl/protocol';
import { runDaemon, type Daemon } from '../../src/daemon/main';
import { handle } from '../../src/daemon/peer';
import { keeps } from '../support/law';

const RELAY = '/ip4/127.0.0.1/tcp/1/p2p/relaytest';

async function daemon(hub: MemoryHub, role: Role, label: string, dir: string): Promise<Daemon> {
  const d = await runDaemon(
    {
      role,
      label,
      party: 'cosys-replication',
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
  if (!d) throw new Error(`the ${label} did not boot`);
  return d;
}

const result = async (d: Daemon, verb: string, args: Answer = {}): Promise<Answer> => {
  const reply: Reply = await handle(d.peer, d.registry, d.peer.info.role, verb, args);
  if (!reply.body.ok) throw new Error(`${verb}: ${JSON.stringify(reply.body.error)}`);
  return reply.body.result;
};

const privately = (path: string, text: string): string => {
  writeFileSync(path, `${text}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
  return path;
};

/** The ids of the shared records a peer holds, admitted by its door. */
const sharedIds = async (d: Daemon): Promise<string[]> =>
  (await d.peer.storage.log())
    .filter((r) => sharedRegistry().admits(r))
    .map((r) => r.id)
    .sort();

/** What each peer holds of the shared records, in the order given: its sorted ids. */
const holdings = async (ds: readonly Daemon[]): Promise<string> =>
  JSON.stringify(await Promise.all(ds.map(sharedIds)));

/** Rounds every wait runs, as the fixed wait did, before it looks for quiet. */
const MIN_ROUNDS = 3;
/** Rounds in a row that change nothing before the forwards count as settled. */
const QUIET_ROUNDS = 2;
/** Rounds after which replication that has not settled is a failure of its own. */
const MAX_ROUNDS = 50;

/**
 * Waits until the in-flight forwards settle: every replicator push runs in order, round after
 * round, at least `MIN_ROUNDS` and then until `QUIET_ROUNDS` rounds in a row leave every peer's
 * shared ids as they were. A member forwards an arrival with a push it does not wait for
 * (`daemon/main.ts`), so one quiet round can fall between such a push and its delivery; two in a
 * row, judged by the ids themselves rather than their count, cannot. A fixed three rounds passed
 * alone and failed under the pre-push hook's load (2026-12-12), with a peer three records short;
 * the law is unchanged, and only how long the test waits for it is.
 */
const settled = async (...ds: Daemon[]): Promise<void> => {
  let before = await holdings(ds);
  let quiet = 0;
  for (let round = 1; round <= MAX_ROUNDS; round++) {
    for (const d of ds) await d.peer.replicate?.();
    const after = await holdings(ds);
    quiet = after === before ? quiet + 1 : 0;
    before = after;
    if (round >= MIN_ROUNDS && quiet >= QUIET_ROUNDS) return;
  }
  const counts = (JSON.parse(before) as string[][]).map((ids) => ids.length);
  throw new Error(
    `replication still changing after ${MAX_ROUNDS} rounds: ${counts.join(', ')} shared records`,
  );
};

keeps(
  'C6',
  'every peer of a network ends up with the same shared records, and only those',
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'vt-repl-'));
    const secrets = join(root, 'secrets');
    mkdirSync(secrets, { mode: 0o700 });
    const token = privately(join(root, 'o.token'), bytesToHex(new Uint8Array(32).fill(3)));
    const khToken = privately(join(root, 'k.token'), bytesToHex(new Uint8Array(32).fill(5)));
    const vToken = privately(join(root, 'v.token'), bytesToHex(new Uint8Array(32).fill(6)));
    const hub = new MemoryHub();
    const officer = await daemon(hub, 'officer', 'officer', join(root, 'officer'));
    const kh = await daemon(hub, 'keyholder', 'kh-a', join(root, 'kh-a'));
    const voter = await daemon(hub, 'voter', 'v1', join(root, 'v1'));
    try {
      const name = 'River Town';
      const networkHash = String(
        (await result(officer, 'found', { name, tokenFile: token })).networkHash,
      );
      const kc = join(secrets, 'kc');
      const kf = join(secrets, 'kf');
      await result(officer, 'mint', { networkHash, codeFile: kc, fingerprintFile: kf });
      await result(kh, 'join', {
        codeFile: kc,
        expectFingerprintFile: kf,
        networkHash,
        expectName: name,
        tokenFile: khToken,
      });
      const vc = join(secrets, 'vc');
      const vf = join(secrets, 'vf');
      await result(officer, 'mint', { networkHash, codeFile: vc, fingerprintFile: vf });
      await result(voter, 'join', { codeFile: vc, expectFingerprintFile: vf, tokenFile: vToken });

      // The officer writes after both joined: the election and its seats reach both members.
      const { electionId } = await result(officer, 'create-election', {
        network: networkHash,
        tokenFile: token,
      });
      const seat = await result(officer, 'invite-keyholder', {
        network: networkHash,
        election: electionId,
        name: 'kh-a',
        tokenFile: token,
      });
      // A private draft stays on the officer's peer (X9).
      await result(officer, 'revise-election', {
        network: networkHash,
        election: electionId,
        title: 'Spring vote',
      }).catch(() => undefined);

      // The keyholder writes: its answer reaches the officer, and through it the voter.
      await result(kh, 'accept', {
        network: networkHash,
        shareFile: String(seat.shareFile),
        tokenFile: khToken,
      });
      await settled(officer, kh, voter);

      const o = await sharedIds(officer);
      expect(o.length).toBeGreaterThan(0);
      expect(await sharedIds(kh)).toEqual(o);
      expect(await sharedIds(voter)).toEqual(o);
      for (const d of [kh, voter]) {
        // Nothing was set aside: each arrival passed the receiver's own door.
        expect(await d.peer.storage.quarantined()).toEqual([]);
        // Only shared records travel.
        expect((await d.peer.storage.log()).every((r) => sharedRegistry().admits(r))).toBe(true);
      }
      const drafts = (await officer.peer.drafts.log()).map((r) => r.id);
      for (const d of [kh, voter]) {
        const ids = new Set((await d.peer.storage.log()).map((r) => r.id));
        expect(drafts.filter((id) => ids.has(id))).toEqual([]);
      }
    } finally {
      await officer.stop('test');
      await kh.stop('test');
      await voter.stop('test');
      rmSync(root, { recursive: true, force: true });
    }
  },
);
