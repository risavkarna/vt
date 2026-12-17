/**
 * Law A5: for every registrant, the authority's signature binds the digests of its public,
 * selective and private details, so a change to any tier breaks the signature.
 *
 * - **Digests.** For seeded tiers and a seeded change to one of them (a public name, an extra
 *   field, a selective or a private detail added, removed or altered), the registrant's digest of
 *   that tier changes and the other two do not.
 * - **Signature.** A registrant whose tier digests are changed after signing fails its signature,
 *   as any change to a signed body does.
 * - **The public tier through the door.** The officer's public tier record must hash to its
 *   registrant's public digest: the one the voter gave is admitted, a changed one is refused, and a
 *   lifecycle action keeps the same digests or is refused.
 */

import type { Rec } from '@cosys/meta';
import { gen } from '@cosys/meta';
import { expect } from 'vitest';

import { decideRequest, type Tiers } from '../../src/election/ceremony';
import {
  enactRegistrant,
  lifecycle,
  registrantPublic,
  tierDigests,
  type RegistrantBody,
} from '../../src/election/registrant';
import { record } from '../../src/records';
import { forAll, keeps } from '../support/law';
import { setup } from '../support/ceremony';

const detail = (r: () => number, i: number) => ({
  name: `d${String(i)}`,
  value: `v${String(r())}`,
});
const tiersGen = (r: () => number): Tiers => ({
  public: {
    firstName: `F${String(gen.int(0, 9)(r))}`,
    lastName: `L${String(gen.int(0, 9)(r))}`,
    ...(gen.int(0, 1)(r) === 1 ? { district: `D${String(gen.int(0, 9)(r))}` } : {}),
    extraFields: { n: gen.int(0, 9)(r) },
  },
  selectiveDetails: Array.from({ length: gen.int(0, 3)(r) }, (_, i) => detail(r, i)),
  privateDetails: Array.from({ length: gen.int(0, 3)(r) }, (_, i) => detail(r, i)),
});

type Slot = 'public' | 'selective' | 'private';
function changed(t: Tiers, slot: Slot, how: number): Tiers {
  if (slot === 'public') {
    const pub = { ...t.public };
    if (how === 0) pub.firstName = `${String(pub.firstName)}x`;
    else if (how === 1) pub.extraFields = { n: -1 };
    else pub.district = `${String(pub.district ?? '')}y`;
    return { ...t, public: pub };
  }
  const list = slot === 'selective' ? t.selectiveDetails : t.privateDetails;
  const next =
    how === 0 || list.length === 0
      ? [...list, { name: 'extra', value: 'z' }]
      : how === 1
        ? list.slice(1)
        : [{ ...list[0]!, value: `${list[0]!.value}w` }, ...list.slice(1)];
  return slot === 'selective' ? { ...t, selectiveDetails: next } : { ...t, privateDetails: next };
}

keeps('A5', 'a change to any one tier changes that tier’s digest and only that one', () => {
  const runs = forAll(
    'A5 digests',
    (r) => ({
      t: tiersGen(r),
      slot: (['public', 'selective', 'private'] as const)[gen.int(0, 2)(r)]!,
      how: gen.int(0, 2)(r),
    }),
    ({ t, slot, how }) => {
      const before = tierDigests('reg', t);
      const after = tierDigests('reg', changed(t, slot, how));
      return (['public', 'selective', 'private'] as const).every((s) =>
        s === slot ? before[s] !== after[s] : before[s] === after[s],
      );
    },
    { seed: 20261217, runs: 300 },
  );
  expect(runs).toBe(300);
});

keeps('A5', 'the registrant’s signature and the door hold every tier to its digest', async () => {
  const { w, publish, request } = await setup();
  const tiers: Tiers = {
    public: { firstName: 'Asha', lastName: 'Rai', extraFields: {} },
    selectiveDetails: [{ name: 'district', value: 'Ilam' }],
    privateDetails: [{ name: 'dob', value: '1990-01-01' }],
  };
  const approval = decideRequest(
    'o1',
    request,
    { outcome: 'a', checklist: ['id'], reasonDigest: '' },
    3,
  );
  await publish('o1', approval);
  const registered = enactRegistrant('o1', request, approval, 3, tiers);
  await publish('o1', registered);

  // The signature covers the digests: the same registrant with one digest changed fails it.
  const signed = w.sign('o1', registered) as Rec & { sig: string };
  for (const slot of ['public', 'selective', 'private'] as const) {
    const body = registered.body as RegistrantBody;
    const forged = {
      ...signed,
      body: { ...body, tiers: { ...body.tiers, [slot]: '0'.repeat(64) } },
    };
    expect(w.signatureRefusal(forged), slot).not.toBeNull();
  }

  // A public tier the digest does not name is refused; the voter's own is admitted.
  const altered = registrantPublic('o1', registered, { ...tiers.public, firstName: 'Bimala' }, 3);
  await expect(w.publish('o1', altered)).rejects.toThrow(
    /public tier its registrant's digest names/,
  );
  const honest = registrantPublic('o1', registered, tiers.public, 3);
  await publish('o1', honest);
  expect((await w.log('o1')).has(honest.id)).toBe(true);

  // A lifecycle action keeps the digests; one that changes them is refused.
  await publish(
    'o1',
    lifecycle('o1', registered, { status: 's', expiration: registered.body.expiration }, 4),
  );
  const moved = record({
    ...lifecycle('o1', registered, { status: 'r', expiration: registered.body.expiration }, 5),
    body: { ...registered.body, status: 'r', tiers: tierDigests('other', tiers) },
  } as never) as Rec;
  await expect(w.publish('o1', moved)).rejects.toThrow(/with the same tiers/);
});
