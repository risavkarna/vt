/**
 * Law C4, congruence: for every wiring W, if B is bisimilar to B′ then C(W, B) is bisimilar to
 * C(W, B′).
 *
 * The components are vt's storage boxes, which law K1 and G2 hold bisimilar on their own: the
 * in-process box, the SQLite box and the Quereus bridge box. The wiring is the world: the parties of
 * a whole election, its courier and its doors. A seeded wiring gives each party one of the three
 * boxes; the composite runs the widened whole-election script. Every such composite answers every
 * step as the all-in-process one does and every party ends holding the same records by concept and
 * reading the same results, compared as the differential compares (drawn keys and ids renamed by
 * first appearance, since the key ceremony draws fresh randomness on every run).
 */

import { createHash } from 'node:crypto';

import type { Rec } from '@cosys/meta';
import { gen } from '@cosys/meta';
import { expect } from 'vitest';

import { openSqliteStorage } from '../../src/boxes/sqlite';
import { memoryStorage, type StorageBox } from '../../src/boxes/storage';
import { lazyBridgeStorage } from '../../src/bridge/stacks';
import { resultsOf } from '../../src/election/results';
import { run } from '../../src/script/script';
import { widened } from '../../src/script/widen';
import { World } from '../../src/world';
import { forAllAsync, keeps } from '../support/law';

const BOXES: readonly ((clock: () => number) => StorageBox)[] = [
  (clock) => memoryStorage(clock),
  (clock) => openSqliteStorage(':memory:', clock).box,
  (clock) => lazyBridgeStorage(clock),
];

const script = widened(4);

/**
 * What a composite shows, as the differential compares it (ADR-0009): keys, ids and other drawn
 * values renamed by first appearance, since a key ceremony draws fresh randomness on every run.
 */
function observed(x: unknown): string {
  const names = new Map<string, string>();
  return JSON.stringify(x, (_k, v: unknown) =>
    typeof v === 'string' && /^(0[23])?[0-9a-f]{16,}$|^[0-9a-f-]{36}$/.test(v)
      ? (names.get(v) ?? (names.set(v, `<${String(names.size)}>`), `<${String(names.size - 1)}>`))
      : v,
  );
}

async function composite(box: (party: string) => number): Promise<string> {
  const w = new World(
    script.parties,
    (party, clock) => BOXES[box(party)]!(clock),
    (party) => new Uint8Array(createHash('sha256').update(`vt-congruence/1:${party}`).digest()),
  );
  const outcomes = await run(script, w);
  const parties: Record<string, unknown> = {};
  for (const name of w.names()) {
    const log = await w.log(name);
    const concepts: Record<string, number> = {};
    for (const c of log
      .records()
      .map((r) => r.concept)
      .sort())
      concepts[c] = (concepts[c] ?? 0) + 1;
    const elections = log
      .records()
      .filter((r: Rec) => r.concept.startsWith('election_proposal'))
      .map((r) => (r.body as { election?: string }).election ?? '');
    parties[name] = { concepts, results: elections.map((id) => resultsOf(log, id)) };
  }
  return observed({ outcomes, parties });
}

keeps(
  'C4',
  'swapping bisimilar storage boxes in any wiring keeps the whole election the same',
  async () => {
    const reference = await composite(() => 0);
    // The composite is a function of its wiring: the same wiring twice reads the same.
    expect(await composite(() => 0)).toBe(reference);
    const names = script.parties.map((p) => p.name);
    const runs = await forAllAsync(
      'C4 congruence',
      (r) => Object.fromEntries(names.map((n) => [n, gen.int(0, BOXES.length - 1)(r)])),
      async (wiring) => (await composite((p) => wiring[p] ?? 0)) === reference,
      { seed: 20261217, runs: 6 },
    );
    expect(runs).toBe(6);
  },
  300_000,
);
