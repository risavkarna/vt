/**
 * An index kept beside a concept's records says what reading them all again says, however the
 * records arrive: at the end, in the middle, or in a new log (`src/grown.ts`, 2026-12-30).
 */

import { PenLog, gen, mulberry32, targets, type Rec } from '@cosys/meta';
import { expect } from 'vitest';

import { ASSOCIATION_DECISION, key } from '../../src/concepts';
import { naming } from '../../src/grown';
import { record } from '../../src/records';
import { forAll, keeps } from '../support/law';

const CONCEPT = key(ASSOCIATION_DECISION);

keeps('C5', 'a door that keeps an index of the held records reads what the log holds', () => {
  const stepsOn = naming(CONCEPT, 'decides');
  const runs = forAll(
    'index = filter',
    gen.int(1, 1_000_000),
    (seed) => {
      const rand = mulberry32(seed);
      const int = (n: number): number => Math.floor(rand() * n);
      const editable = PenLog.editable<unknown>();
      let log = PenLog.empty<unknown>();
      for (let i = 0; i < 40; i++) {
        const batch: Rec[] = Array.from({ length: 1 + int(4) }, (_, j) =>
          record({
            concept: rand() < 0.8 ? CONCEPT : 'other@1',
            author: 'o1',
            stamp: int(50),
            entity: `step/${String(i)}/${String(j)}`,
            refs: [{ role: rand() < 0.8 ? 'decides' : 'of', target: `q${String(int(5))}` }],
            body: {},
          }),
        );
        editable.appendAll(batch);
        log = log.appendAll(batch);
        if (rand() < 0.4) continue;
        for (const held of [editable, log])
          for (let q = 0; q < 5; q++) {
            const id = `q${String(q)}`;
            const ids = (rs: readonly Rec[]): string =>
              rs
                .map((r) => r.id)
                .sort()
                .join();
            const read = held
              .records()
              .filter((r) => r.concept === CONCEPT && targets(r, 'decides').includes(id));
            if (ids(stepsOn(held, id)) !== ids(read)) return false;
          }
      }
      return true;
    },
    { runs: 200 },
  );
  expect(runs).toBe(200);
});
