/**
 * Law H3, the closed world (plan task 1.1): a record of a concept the spec does not list, or with a
 * role its concept does not declare, is refused at every door. The doors are where a record enters a
 * party's store: `World.publish` (the author's own write), the world's arrival step, and a daemon's
 * courier door, for each role.
 *
 * The spec each door is checked against is the declared list itself, read here without the
 * registry, so a registry that admitted more or less than the lists say would fail.
 */

import { KERNEL_ROLES, type Concept, type Gen, type Rec } from '@cosys/meta';
import { expect } from 'vitest';

import { memoryStorage } from '../../src/boxes/storage';
import {
  AUTHORITY_CONCEPTS,
  DEVICE_CONCEPTS,
  FINAL_VOTE,
  SHARED_CONCEPTS,
  key,
  voteDraft,
} from '../../src/concepts';
import { CONCEPTS_FOR, arrivalDoor } from '../../src/daemon/arrival';
import { NO_NETWORK } from '../../src/validation';
import { World, addressOf } from '../../src/world';
import { forAllAsync, keeps } from '../support/law';

const WINDOW = { witnessesNeeded: 1, witnesses: ['t1'] };
const EVERY: readonly Concept[] = [
  ...SHARED_CONCEPTS,
  ...AUTHORITY_CONCEPTS,
  ...DEVICE_CONCEPTS,
  FINAL_VOTE,
  voteDraft(WINDOW),
];
const UNDECLARED = ['vote@1', 'election@2', 'Election@1', 'ballot', 'registrant_privat@1', '@1'];
const ROLES = [
  ...new Set([...KERNEL_ROLES, ...EVERY.flatMap((c) => c.roles ?? []), 'owner', 'approved_by']),
];

/** Does `spec` admit `r`? Its concept is listed, and each of its roles is the concept's or the kernel's. */
const admits =
  (spec: readonly Concept[]) =>
  (r: Rec): boolean => {
    const c = spec.find((x) => key(x) === r.concept);
    if (!c) return false;
    const allowed = new Set<string>([...(c.roles ?? []), ...KERNEL_ROLES]);
    return r.refs.every((x) => allowed.has(x.role));
  };

const pick = <T>(rand: () => number, xs: readonly T[]): T =>
  xs[Math.floor(rand() * xs.length)] as T;

let made = 0;
/** A record of a declared concept (somewhere) or an undeclared one, with zero to two roles. */
const records: Gen<Rec> = (rand) => {
  const concept = rand() < 0.75 ? key(pick(rand, EVERY)) : pick(rand, UNDECLARED);
  const refs = Array.from({ length: Math.floor(rand() * 3) }, (_, i) => ({
    role: rand() < 0.8 ? pick(rand, ROLES) : pick(rand, ['owner', 'approved_by']),
    target: `t${i}`,
  }));
  return {
    id: `r${made++}`,
    concept,
    author: 'o1',
    stamp: 1,
    entity: 'e1',
    refs,
    body: { n: Math.floor(rand() * 100) },
  };
};

const shared = admits(SHARED_CONCEPTS);

/** A refusal by the closed-world check, as the registry words it. */
const closedWorld = (why: string | undefined): boolean =>
  why !== undefined && /^(undeclared concept |role \S+ not declared by )/.test(why);

keeps(
  'H3',
  'every door refuses a record the spec does not list, and admits one it does',
  async () => {
    const seen = { admitted: 0, refused: 0 };
    await forAllAsync(
      'H3: World.publish',
      records,
      async (r) => {
        const w = new World([
          { name: 'o1', role: 'officer' },
          { name: 'v1', role: 'voter' },
        ]);
        const ok = shared(r);
        seen[ok ? 'admitted' : 'refused']++;
        let why: string | undefined;
        try {
          await w.publish('o1', r);
        } catch (e) {
          why = (e as Error).message.replace(/^refused: /, '');
        }
        const held = (await w.party('o1').store.log()).some((x) => x.id === r.id);
        // A record the spec lists may still be refused later, for its signature or id (plan 1.5),
        // but never for this reason.
        return ok ? !closedWorld(why) : closedWorld(why) && !held;
      },
      { seed: 1, runs: 80 },
    );

    await forAllAsync(
      'H3: a party of the world receives a record',
      records,
      async (r) => {
        const w = new World([{ name: 'v1', role: 'voter' }]);
        const outsider = w.hub.join('outsider01', () => {});
        await outsider.send(addressOf('v1'), r);
        await w.settle();
        const store = w.party('v1').store;
        const held = (await store.log()).some((x) => x.id === r.id);
        const aside = (await store.quarantined()).find((q) => q.record.id === r.id);
        if (shared(r)) return !closedWorld(aside?.reason);
        return !held && closedWorld(aside?.reason);
      },
      { seed: 2, runs: 80 },
    );

    for (const [role, spec] of [
      ['officer', [...SHARED_CONCEPTS, ...AUTHORITY_CONCEPTS]],
      ['keyholder', SHARED_CONCEPTS],
      ['voter', SHARED_CONCEPTS],
    ] as const) {
      await forAllAsync(
        `H3: a ${role} daemon's courier door`,
        records,
        async (r) => {
          const storage = memoryStorage();
          await arrivalDoor(storage, CONCEPTS_FOR[role]())(r);
          const aside = await storage.quarantined();
          // A daemon is on no network before plan 2.1: nothing is logged; a refusal keeps its reason.
          return (
            (await storage.log()).length === 0 &&
            aside.length === 1 &&
            (aside[0]?.reason === NO_NETWORK) === admits(spec)(r)
          );
        },
        { seed: 3, runs: 80 },
      );
    }

    // The draws reach both sides of the law, so it is not kept by refusing, or admitting, everything.
    expect(seen.admitted).toBeGreaterThan(10);
    expect(seen.refused).toBeGreaterThan(10);
  },
);

keeps('H3', 'the doors refuse what only another holder declares', async () => {
  const w = new World([{ name: 'o1', role: 'officer' }]);
  const at = (concept: Concept): Rec => ({
    id: `x-${concept.name}`,
    concept: key(concept),
    author: 'o1',
    stamp: 1,
    entity: 'e1',
    refs: [],
    body: {},
  });
  // A shared store never takes a draft, a final vote, a task or a registrant's private details.
  for (const c of [voteDraft(WINDOW), FINAL_VOTE, ...DEVICE_CONCEPTS, ...AUTHORITY_CONCEPTS]) {
    await expect(w.publish('o1', at(c))).rejects.toThrow(/^refused: undeclared concept/);
  }
  // An officer's daemon takes the authority's own records; a voter's does not.
  const officer = memoryStorage();
  const voter = memoryStorage();
  for (const c of AUTHORITY_CONCEPTS) {
    await arrivalDoor(officer, CONCEPTS_FOR.officer())(at(c));
    await arrivalDoor(voter, CONCEPTS_FOR.voter())(at(c));
  }
  expect(new Set((await officer.quarantined()).map((q) => q.reason))).toEqual(
    new Set([NO_NETWORK]),
  );
  expect((await voter.quarantined()).every((q) => q.reason.startsWith('undeclared concept'))).toBe(
    true,
  );
});
