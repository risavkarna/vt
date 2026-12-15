/**
 * Bridge mailboxes across processes (retrospect `docs/review/2026-12-15-bridge-registration-
 * retrospect.md`): two bridge couriers over one stack directory, each with its own file-backed
 * mailbox store and nothing shared in memory, as two daemon processes have. A deposit from one
 * waits in the shared directory for the other to collect, online or not; without the shared
 * store it strands in the depositor's memory and the registration ceremony never reaches the
 * officer. The courier conformance suite's shared in-memory `Mailboxes` cannot see this, so
 * this test never passes one shared instance.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Rec } from '@cosys/meta';
import { afterEach, beforeEach, expect, it } from 'vitest';

import type { CourierBox } from '../../src/boxes/courier';
import { bridgeCourier } from '../../src/bridge/stacks';

const A = 'fileparty001';
const B = 'fileparty002';

interface Body {
  readonly n: number;
}

const rec = (id: string, n = 0, stamp = 1): Rec<Body> => ({
  id,
  concept: 'vote@1',
  author: 'k1',
  stamp,
  entity: 'e1',
  refs: [],
  body: { n },
});

let dir: string;
let open: CourierBox<Body>[] = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'vt-filembox-'));
  open = [];
});

afterEach(async () => {
  for (const c of open) await c.close();
  rmSync(dir, { recursive: true, force: true });
});

async function joinParty(party: string): Promise<CourierBox<Body>> {
  const courier = await bridgeCourier<Body>(dir, 'vt-filembox', party, () => {});
  open.push(courier);
  return courier;
}

it('a deposit waits in the shared directory for a party that collects from its own courier', async () => {
  const a = await joinParty(A);
  // Deposited before B exists: collected later, by B's separate courier instance.
  expect(await a.deposit(B, rec('r2', 0, 5))).toBe('deposited');
  expect(await a.deposit(B, rec('r1', 0, 5))).toBe('deposited');
  expect(await a.deposit(B, rec('r1', 0, 5))).toBe('deposited');
  const b = await joinParty(B);
  expect(await b.collect()).toEqual([rec('r1', 0, 5), rec('r2', 0, 5)]);
  expect(await b.collect()).toEqual([]);
  // Only the party named collects it.
  expect(await a.deposit(B, rec('r3'))).toBe('deposited');
  expect(await a.collect()).toEqual([]);
  expect(await b.collect()).toEqual([rec('r3')]);
});

it('two different records that claim one id are both carried across instances', async () => {
  const a = await joinParty(A);
  await a.deposit(B, rec('r1', 1));
  await a.deposit(B, rec('r1', 2));
  const b = await joinParty(B);
  expect(await b.collect()).toEqual([rec('r1', 1), rec('r1', 2)]);
});
