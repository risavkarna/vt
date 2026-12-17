/**
 * Law B4: for every chain, each step cites its predecessor and only allowed arrows compose:
 * registration p→a or p→r, association p→c→a or p→c→r.
 *
 * Through the door, on the registration ceremony as the officer's verbs write it:
 *
 * - **Registration.** A decision cites the request it decides, and its outcome is `a` or `r`. A
 *   decision with any other outcome, or one that cites anything but a registration request, is
 *   refused.
 * - **Association.** A step cites the request it decides. A `c` step follows the request; an `a` or
 *   an attestation refusal follows a held `c` step on the same request, and an `a` follows the
 *   answer to that step's challenge too. The skip `p→a` waits and never enters a view. Re-association
 *   keeps upstream's one direct arrow, `p→r` when an officer does not approve it.
 * - **Any order.** The checks read what is held, never what is missing, so the chain's records
 *   delivered in any order end with all of them held, as one at a time in order does.
 */

import type { Gen } from '@cosys/meta';
import { expect } from 'vitest';

import { memoryStorage } from '../../src/boxes/storage';
import { key, sharedRegistry } from '../../src/concepts';
import { Door } from '../../src/door';
import { answer, challenge, decideAssociation, decideRequest } from '../../src/election/ceremony';
import { VOTER, setup } from '../support/ceremony';
import { forAllAsync, keeps } from '../support/law';

/** The records in a seeded order. */
const shuffled =
  <T>(xs: readonly T[]): Gen<T[]> =>
  (r) => {
    const out = [...xs];
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(r() * (i + 1));
      [out[i], out[j]] = [out[j] as T, out[i] as T];
    }
    return out;
  };

const refusedOn = async (p: Promise<unknown>, why: RegExp): Promise<void> => {
  await expect(p).rejects.toThrow(why);
};

keeps(
  'B4',
  'a registration decision cites its request, and its arrows are p→a and p→r',
  async () => {
    const { w, publish, request, device } = await setup();
    for (const outcome of ['c', 'x'] as const)
      await refusedOn(
        w.publish(
          'o1',
          decideRequest(
            'o1',
            request,
            { outcome, checklist: ['id'], reasonDigest: '' } as never,
            4,
          ),
        ),
        /outcome is a or r/,
      );
    // A decision that decides something other than a registration request.
    await refusedOn(
      w.publish(
        'o1',
        decideRequest(
          'o1',
          device as never,
          { outcome: 'a', checklist: ['id'], reasonDigest: '' },
          4,
        ),
      ),
      /registration request/,
    );
    await publish(
      'o1',
      decideRequest('o1', request, { outcome: 'a', checklist: ['id'], reasonDigest: '' }, 4),
    );
  },
);

keeps(
  'B4',
  'an association goes p→c→a: the skip p→a waits, and a waits for the answer',
  async () => {
    const { w, publish, device } = await setup();
    const skip = decideAssociation('o1', device, { status: 'a', refusal: '' }, 4);
    await refusedOn(w.publish('o1', skip), /no challenge step/);
    const refusal = decideAssociation(
      'o1',
      device,
      { status: 'r', refusal: 'token-attestation-refused' },
      4,
    );
    await refusedOn(w.publish('o1', refusal), /no challenge step/);

    const step = decideAssociation('o1', device, { status: 'c', refusal: '' }, 4);
    await publish('o1', step);
    const posed = challenge('o1', step, '9a'.repeat(32), 4);
    await publish('o1', posed);
    // Challenged but not answered: the refusal may follow, the acceptance may not yet.
    await refusedOn(w.publish('o1', skip), /not answered/);
    await publish(VOTER, answer(VOTER, posed, 4));
    await publish('o1', skip);
    expect((await w.log('o1')).has(skip.id)).toBe(true);
  },
);

keeps('B4', 'the chain delivered in any order ends with every step held, as in order', async () => {
  const { w, publish, signed, device } = await setup();
  const step = decideAssociation('o1', device, { status: 'c', refusal: '' }, 4);
  await publish('o1', step);
  const posed = challenge('o1', step, '9a'.repeat(32), 4);
  await publish('o1', posed);
  await publish(VOTER, answer(VOTER, posed, 4));
  await publish('o1', decideAssociation('o1', device, { status: 'a', refusal: '' }, 5));
  const chain = signed.slice(-4);
  const base = signed.slice(0, -4);
  await forAllAsync(
    'B4 arrows in any order',
    shuffled(chain),
    async (order) => {
      const box = memoryStorage(() => 0);
      const door = new Door(box, { concepts: sharedRegistry(), directory: w.directory });
      await door.arriveMany([...base, ...order]);
      const held = new Set((await box.log()).map((r) => r.id));
      return chain.every((r) => held.has(r.id));
    },
    { seed: 20261217, runs: 24 },
  );
});
