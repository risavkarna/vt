/**
 * Small-set generators for records and logs, shared by this package's tests and by anyone writing
 * laws over their own concepts: three authors, two entities, four stamps, so ties and repeats are
 * common.
 *
 * @module
 */

import type { Rec } from './macer';
import { PenLog } from './log';
import { gen, type Gen } from './laws';

export const AUTHORS = ['ana', 'bina', 'chandra'] as const;
export const ENTITIES = ['e1', 'e2'] as const;
export const STAMPS = [1, 2, 3, 4] as const;

/** A record of `concept` with a body from `body`, its id made from its fields so equal fields give one id. */
export const recordGen =
  <B>(concept: string, body: Gen<B>): Gen<Rec<B>> =>
  (r) => {
    const author = gen.pick(AUTHORS)(r);
    const entity = gen.pick(ENTITIES)(r);
    const stamp = gen.pick(STAMPS)(r);
    const b = body(r);
    return {
      id: `${concept}/${author}/${entity}/${stamp}/${JSON.stringify(b)}`,
      concept,
      author,
      stamp,
      entity,
      refs: [],
      body: b,
    };
  };

/** A log of up to `max` records drawn from `g` (records with one id are one record). */
export const logGen =
  <B>(g: Gen<Rec<B>>, max = 8): Gen<PenLog<B>> =>
  (r) =>
    PenLog.of(gen.array(g, max)(r));
