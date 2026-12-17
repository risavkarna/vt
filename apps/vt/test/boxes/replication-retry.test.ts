/**
 * A send that does not reach a party is tried again when its wait is over, with nothing new to
 * send and no other push to carry it (2026-12-18): before, only a later push tried again, and a peer
 * with nothing more to write left the party without what the failed send carried.
 */

import type { Rec, Registry as Concepts } from '@cosys/meta';
import { describe, expect, it } from 'vitest';

import type { CourierBox } from '../../src/boxes/courier';
import { openSqliteStorage } from '../../src/boxes/sqlite';
import { bundleRecords } from '../../src/bundles';
import type { Cadre } from '../../src/cadre';
import { Replicator } from '../../src/replication';

const rec = (id: string): Rec =>
  ({ id, concept: 'c@1', author: 'a', stamp: 1, entity: id, refs: [], body: {} }) as unknown as Rec;

describe('the replicator', () => {
  it('tries a party again when its wait is over, with no other push', async () => {
    const storage = openSqliteStorage(':memory:').box;
    await storage.append(rec('r1'));
    const got: string[] = [];
    let tries = 0;
    const courier = {
      party: 'me',
      send: async (_to: string, r: Rec) => {
        tries++;
        if (tries === 1) return 'unreachable' as const;
        for (const x of bundleRecords(r) ?? [r]) got.push(x.id);
        return 'delivered' as const;
      },
    } as unknown as CourierBox;
    // One party, which receives every shared record.
    const cadre = {
      partiesSince: (n: number) => (n === 0 ? ['them'] : []),
      partyCount: () => 1,
      partyAt: (i: number) => (i === 0 ? 'them' : undefined),
      partiesOf: () => new Set<string>(),
      wide: () => ['them'],
      memberUsers: () => new Map<string, string>(),
    } as unknown as Cadre;
    const shared = (() => ({ admits: () => true })) as unknown as () => Concepts;
    const replicator = new Replicator(storage, () => courier, cadre, shared);
    try {
      await replicator.push();
      expect(tries).toBe(1);
      expect(got).toEqual([]);
      // The first wait is a second.
      await new Promise((r) => setTimeout(r, 1500));
      expect(got).toEqual(['r1']);
    } finally {
      replicator.close();
    }
  });
});
