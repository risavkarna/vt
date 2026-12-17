/**
 * Law T2: every strike-out names exactly one earlier version of the same entity, signed by the same
 * party.
 *
 * Two halves. The writer: `VoterDevice` only ever writes well-formed strike-outs, however a voter's
 * two devices interleave their drafts and syncs. The reader: a malformed strike-out (two targets,
 * another party's version, a later version, another entity's) is not a version at all to
 * `versions` and `live`, so held beside the genuine drafts it changes nothing a view reads.
 */

import {
  PenLog,
  gen,
  strikeRefusal,
  targets,
  versions,
  live,
  type Gen,
  type Rec,
} from '@cosys/meta';
import { expect } from 'vitest';

import { key, voteDraft } from '../../src/concepts';
import { draftWindow } from '../../src/election/election';
import { VoterDevice } from '../../src/election/vote';
import { record } from '../../src/records';
import { forAll, keeps } from '../support/law';
import { EID, ELECTION } from '../support/election';

const CONCEPT = voteDraft(draftWindow(ELECTION));
const KEY = key(CONCEPT);
const BALLOT = 'chair';
const ENTITY = `${EID}/${BALLOT}`;
const OPTIONS = ['asha', 'bimal'] as const;

type Step =
  | { readonly kind: 'draft'; readonly on: 0 | 1; readonly choice: string }
  | { readonly kind: 'sync' };

const step: Gen<Step> = (r) =>
  gen.int(0, 3)(r) === 0
    ? { kind: 'sync' }
    : { kind: 'draft', on: gen.pick([0, 1] as const)(r), choice: gen.pick(OPTIONS)(r) };

/** Runs the steps on one voter's two devices, a draft a second, and returns the merged drafts. */
function drafted(steps: readonly Step[]): PenLog {
  const devices = [0, 1].map(() => new VoterDevice('va', ELECTION, EID)) as [
    VoterDevice,
    VoterDevice,
  ];
  steps.forEach((s, i) => {
    if (s.kind === 'sync') devices[0].syncWith(devices[1]);
    else devices[s.on].draft(BALLOT, s.choice, 11 + i / 10);
  });
  devices[0].syncWith(devices[1]);
  return PenLog.of<unknown>(devices[0].drafts());
}

keeps(
  'T2',
  'every strike-out a voter’s devices write names one earlier version of the entity, by the voter',
  () => {
    forAll(
      'T2 writer',
      gen.array(step, 30),
      (steps) => {
        const log = drafted(steps);
        return log.records().every((v) => {
          const struck = targets(v, 'strikes');
          if (struck.length > 1) return false;
          const old = struck[0] === undefined ? undefined : log.get(struck[0]);
          return (
            strikeRefusal(v, (id) => log.get(id)) === null &&
            (old === undefined ||
              (old.entity === v.entity && old.author === v.author && old.stamp < v.stamp))
          );
        });
      },
      { seed: 20261217, runs: 300 },
    );
  },
);

keeps(
  'T2',
  'a malformed strike-out is no version, and held beside the drafts changes nothing',
  () => {
    const genuine = drafted([
      { kind: 'draft', on: 0, choice: 'asha' },
      { kind: 'draft', on: 0, choice: 'bimal' },
      { kind: 'sync' },
      { kind: 'draft', on: 1, choice: 'asha' },
    ]);
    const [first, second, third] = genuine.records() as [Rec, Rec, Rec];
    expect(live(genuine, CONCEPT, KEY, ENTITY)?.id).toBe(third.id);

    const forged = (author: string, stamp: number, refs: Rec['refs'], entity = ENTITY): Rec =>
      record({ concept: KEY, author, stamp, entity, refs, body: { choice: 'bimal' } });
    const malformed = [
      // Two versions struck at once.
      forged('va', 12, [
        { role: 'strikes', target: first.id },
        { role: 'strikes', target: third.id },
      ]),
      // Another party's strike of the voter's version.
      forged('vb', 12, [{ role: 'strikes', target: third.id }]),
      // A strike of a later version.
      forged('va', 10.5, [{ role: 'strikes', target: second.id }]),
      // A strike from another entity's version.
      forged('va', 12, [{ role: 'strikes', target: third.id }], `${EID}/other`),
      // A strike of a version the log does not hold.
      forged('va', 12, [{ role: 'strikes', target: 'nowhere' }]),
    ];
    for (const m of malformed) {
      const log = genuine.append(m);
      expect(
        strikeRefusal(m, (id) => log.get(id)),
        m.id,
      ).not.toBeNull();
      expect(versions(log, KEY, ENTITY).map((v) => v.id)).not.toContain(m.id);
      expect(live(log, CONCEPT, KEY, ENTITY)?.id, m.id).toBe(third.id);
    }
  },
);
