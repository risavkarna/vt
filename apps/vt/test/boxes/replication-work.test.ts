/**
 * What a push does for a party that receives every record, and holds them all already (2026-12-30):
 * it does not send a record back to the party it came from, and it checks again a few of the records
 * held at each turn, not all of them, and in time every one.
 */

import type { Rec, Registry as Concepts } from '@cosys/meta';
import { describe, expect, it } from 'vitest';

import type { CourierBox } from '../../src/boxes/courier';
import { openSqliteStorage } from '../../src/boxes/sqlite';
import { watched } from '../../src/boxes/watched';
import { bundleRecords } from '../../src/bundles';
import type { Cadre } from '../../src/cadre';
import { Interests } from '../../src/interest';
import { Replicator } from '../../src/replication';

const rec = (id: string): Rec =>
  ({ id, concept: 'c@1', author: 'a', stamp: 1, entity: id, refs: [], body: {} }) as unknown as Rec;

function setUp(): { got: string[]; add: (id: string) => Promise<unknown>; replicator: Replicator } {
  const store = watched(openSqliteStorage(':memory:').box);
  const got: string[] = [];
  const courier = {
    party: 'me',
    send: async (_to: string, r: Rec) => {
      for (const x of bundleRecords(r) ?? [r]) got.push(x.id);
      return 'delivered' as const;
    },
  } as unknown as CourierBox;
  const cadre = {
    partiesSince: (n: number) => (n === 0 ? ['them'] : []),
    partyCount: () => 1,
    partyAt: (i: number) => (i === 0 ? 'them' : undefined),
    partiesOf: () => new Set<string>(),
    wide: () => ['them'],
    memberUsers: () => new Map<string, string>(),
  } as unknown as Cadre;
  const shared = (() => ({ admits: () => true })) as unknown as () => Concepts;
  return {
    got,
    add: (id) => store.box.append(rec(id)),
    replicator: new Replicator(store.box, () => courier, cadre, shared, store.drain),
  };
}

describe('a push to a party that holds every record', () => {
  it('sends it what is new, and not what it sent here', async () => {
    const { got, add, replicator } = setUp();
    await add('r1');
    await replicator.push();
    await add('theirs');
    replicator.handedTo('them', ['theirs']);
    await add('r2');
    await replicator.push();
    expect(got).toEqual(['r1', 'r2']);
    replicator.close();
  });

  it('comes round to a record it was never handed, a part of the log at a time', async () => {
    const { got, add, replicator } = setUp();
    const n = 600;
    for (let i = 0; i < n; i++) await add(`r${String(i)}`);
    await replicator.push();
    expect(got).toHaveLength(n);
    const looked: number[] = [];
    const taken = Interests.prototype.taken;
    Interests.prototype.taken = function (from, k) {
      const out = taken.call(this, from, k);
      looked.push(out.length);
      return out;
    };
    try {
      // The fault the sweep is there for: the party's account lacks a record, and nothing else says so.
      (replicator as unknown as { handed: Map<string, Set<string>> }).handed
        .get('them')
        ?.delete('r555');
      await replicator.push();
      expect(got).toHaveLength(n);
      for (let i = 0; i < 3; i++) await replicator.push();
    } finally {
      Interests.prototype.taken = taken;
    }
    expect(got.slice(n)).toEqual(['r555']);
    expect(Math.max(...looked)).toBeLessThanOrEqual(256);
    replicator.close();
  });
});
