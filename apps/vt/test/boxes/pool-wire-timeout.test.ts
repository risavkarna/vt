/**
 * A pool request whose send is slower than its wait: the asker is told the rendezvous did not
 * answer, and nothing else happens. The wait used to reject before the send returned, with nothing
 * awaiting it yet, and the unhandled rejection took the process down (2026-12-18).
 */

import { expect, test } from 'vitest';

import type { CourierBox } from '../../src/boxes/courier';
import { PoolUnreachable, PoolWire } from '../../src/pool-wire';

test('a pool request sent more slowly than its wait fails to the asker, not the process', async () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (e: unknown): void => void unhandled.push(e);
  process.on('unhandledRejection', onUnhandled);
  try {
    const slow = {
      party: 'asker',
      send: () => new Promise((ok) => setTimeout(() => ok('delivered'), 200)),
    } as unknown as CourierBox;
    const wire = new PoolWire(() => slow);
    await expect(wire.ask('rendezvous', { op: 'poll' }, 50)).rejects.toBeInstanceOf(
      PoolUnreachable,
    );
    await new Promise((ok) => setTimeout(ok, 50));
    expect(unhandled).toEqual([]);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});
