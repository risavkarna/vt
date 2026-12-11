/**
 * A daemon's boxes (ADR-0010): it joins the courier as its peer id. A record of a concept its role
 * does not declare is quarantined with the reason (law H3); until records are validated on arrival
 * (plan 1.3) every other record that reaches it is quarantined as `unvalidated`, never logged.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Rec } from '@cosys/meta';
import { expect, test } from 'vitest';

import { MemoryHub } from '../../src/boxes/courier';
import { runDaemon } from '../../src/daemon/main';

test('a record that reaches a daemon is quarantined, with its refusal if it has one, and no view reads it', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'vt-arrivals-'));
  const hub = new MemoryHub();
  try {
    const d = await runDaemon(
      {
        role: 'voter',
        label: 'v1',
        party: 'cosys-arrivals',
        peerDir: join(scratch, 'v1'),
        relayEnv: join(scratch, 'relay.env'),
        posture: 'production',
        acceptTokenAttestations: false,
        relayReadyMs: 5000,
      },
      { out: () => {}, exit: () => {}, courier: (party, on) => hub.join(party, on) },
    );
    if (!d) throw new Error('the daemon did not boot');
    const peer = d.peer.info.peerId;
    const other = hub.join('otherparty01', () => {});
    expect(await other.reachable(peer)).toBe(true);

    const r: Rec = {
      id: 'r1',
      concept: 'vote@1',
      author: 'k1',
      stamp: 1,
      entity: 'e1',
      refs: [],
      body: { n: 1 },
    };
    const declared: Rec = { ...r, id: 'r2', concept: 'election@1' };
    expect(await other.send(peer, r)).toBe('delivered');
    expect(await other.send(peer, declared)).toBe('delivered');
    expect(await d.peer.storage.log()).toEqual([]);
    const aside = await d.peer.storage.quarantined();
    expect(aside.map((q) => [q.record, q.reason])).toEqual([
      [r, 'undeclared concept vote@1'],
      [declared, 'unvalidated'],
    ]);

    await d.stop('test');
    expect(await other.reachable(peer)).toBe(false);
    await other.close();
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
