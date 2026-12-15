/**
 * Law H5 (docs/spec/laws.md): never a seal that rests on the writer's clock alone.
 *
 * Each seal reads its attestations through `@cosys/meta`'s `sealCounts`, never through a record's
 * own stamp: the polls-closed seal needs the need-th earliest stamp of distinct declared TSAs
 * (`witnessedAt`), and the roll and result seals need a quorum of distinct officers
 * (`finalRoll`, `result`). A writer stamping alone, however early their clock says, moves none of
 * them. The witness half is a seeded property against an oracle restated here from ADR-0003; the
 * quorum halves are the named cases.
 */

import { PenLog, gen, type Rec } from '@cosys/meta';
import { describe, expect } from 'vitest';

import { ROLL_FINAL, WITNESS_STAMP, key } from '../../src/concepts';
import { formBlocks, result, signResult, tally } from '../../src/election/count';
import { createElection, type ElectionBody } from '../../src/election/election';
import { Keyholder, electionKey } from '../../src/election/keys';
import {
  decide,
  finalRoll,
  requestRegistration,
  signRoll,
} from '../../src/election/registration';
import { VoterDevice } from '../../src/election/vote';
import { stamp, witnessedAt } from '../../src/election/witness';
import { record } from '../../src/records';
import { forAll, keeps } from '../support/law';

const ELECTION: ElectionBody = {
  title: 'Board 2027',
  officers: ['o1', 'o2', 'o3'],
  officerNeed: 2,
  tsas: ['t1', 't2', 't3'],
  tsaNeed: 2,
  keyholders: ['k1', 'k2', 'k3'],
  keyholderNeed: 2,
  ballots: [{ id: 'chair', options: ['asha', 'bimal'] }],
  registrationEnds: 10,
  draftsClose: 20,
  castingOpens: 21,
  castingCloses: 30,
};

const e = createElection('o1', 1, ELECTION);
const EID = e.id;

/** The witnessed close an oracle restates: need-th earliest stamp among distinct declared TSAs. */
function oracle(stamps: readonly { readonly by: string; readonly at: number }[]): number | null {
  const earliest = new Map<string, number>();
  for (const s of stamps) {
    if (!ELECTION.tsas.includes(s.by)) continue;
    const had = earliest.get(s.by);
    if (had === undefined || s.at < had) earliest.set(s.by, s.at);
  }
  if (earliest.size < ELECTION.tsaNeed) return null;
  return [...earliest.values()].sort((a, b) => a - b)[ELECTION.tsaNeed - 1] ?? null;
}

/** Registers voters, approving each with two officers; signs no roll. */
function registeredUnsigned(voters: readonly string[]): PenLog {
  let log = PenLog.of<unknown>([e]);
  for (const v of voters) {
    const req = requestRegistration(v, EID, 2);
    log = log
      .append(req)
      .append(decide('o1', ELECTION, req, 'a', 3))
      .append(decide('o2', ELECTION, req, 'a', 3));
  }
  return log;
}

/** Runs the keyholders' DKG through records until the election key is ready. */
function runKeys(base: PenLog): { log: PenLog; holders: Keyholder[] } {
  const holders = ELECTION.keyholders.map((k) => new Keyholder(k, ELECTION, EID));
  let log = base;
  for (let round = 0; round < 6 && !electionKey(log, ELECTION, EID); round++)
    for (const h of holders) log = log.appendAll(h.step(log, 5));
  if (!electionKey(log, ELECTION, EID)) throw new Error('the DKG did not finish');
  return { log, holders };
}

const KEYED = runKeys(PenLog.of<unknown>([e]));
const GROUP = (electionKey(KEYED.log, ELECTION, EID) as { groupKey: string }).groupKey;

/** A whole election through the witnessed close and the key release, as `election.test.ts` builds it. */
function wholeElection(choices: Readonly<Record<string, string>>): PenLog {
  const voters = Object.keys(choices);
  let log = KEYED.log;
  for (const v of voters) {
    const req = requestRegistration(v, EID, 2);
    log = log
      .append(req)
      .append(decide('o1', ELECTION, req, 'a', 3))
      .append(decide('o2', ELECTION, req, 'a', 3));
  }
  for (const o of ['o1', 'o2']) log = log.append(signRoll(o, ELECTION, EID, log, 10));
  const roll = finalRoll(log, ELECTION, EID) as readonly string[];
  const devices = voters.map((v) => new VoterDevice(v, ELECTION, EID));
  devices.forEach((d) => d.draft('chair', choices[d.voter] as string, 12));
  log = log
    .append(stamp('t1', EID, 'drafts_close', 20))
    .append(stamp('t2', EID, 'drafts_close', 20));
  devices.forEach((d) => d.observe(log));
  const finals = devices.map((d) => d.finalVote('chair', GROUP) as Rec<never>);
  const { blocks, refused } = formBlocks(finals, ELECTION, EID, roll, 21);
  if (refused.length > 0) throw new Error('the scene refused a vote');
  log = log
    .appendAll(blocks)
    .append(stamp('t2', EID, 'polls_closed', 30))
    .append(stamp('t3', EID, 'polls_closed', 30));
  for (const h of KEYED.holders.slice(0, 2)) log = log.append(h.release(log, 30));
  return log;
}

describe('H5: no seal rests on the writer\'s clock alone', () => {
  keeps(
    'H5',
    'a witnessed time needs distinct declared TSAs, and the roll and result seals need distinct officers',
    () => {
      // The witness seal, as a property: whoever stamps, whenever their clock says, the witnessed
      // time is the oracle's or nothing.
      forAll(
        'H5 witnessed close',
        gen.array(
          gen.tuple(gen.pick(['o1', 'o2', 't1', 't2', 't3', 'mallory']), gen.int(0, 40)),
          8,
        ),
        (pairs) => {
          const stamps = pairs.map(([by, at]) => ({ by, at }));
          const log = PenLog.of<unknown>([
            e,
            ...stamps.map((s) => stamp(s.by, EID, 'polls_closed', s.at)),
          ]);
          return witnessedAt(log, ELECTION, EID, 'polls_closed') === oracle(stamps);
        },
        { seed: 5, runs: 300 },
      );

      // Named cases the property's oracle already implies, written once for the reader:
      const writerAlone = PenLog.of<unknown>([e, stamp('o1', EID, 'polls_closed', 1)]);
      expect(witnessedAt(writerAlone, ELECTION, EID, 'polls_closed')).toBeNull();
      const outsiders = PenLog.of<unknown>([
        e,
        stamp('mallory', EID, 'polls_closed', 1),
        stamp('mallory', EID, 'polls_closed', 2),
        stamp('mallory', EID, 'polls_closed', 3),
      ]);
      expect(witnessedAt(outsiders, ELECTION, EID, 'polls_closed')).toBeNull();
      const oneTsaTwice = PenLog.of<unknown>([
        e,
        stamp('t1', EID, 'polls_closed', 30),
        stamp('t1', EID, 'polls_closed', 31),
      ]);
      expect(witnessedAt(oneTsaTwice, ELECTION, EID, 'polls_closed')).toBeNull();

      // The roll seal: one officer, twice, and an outsider's forged signature seal nothing.
      const unsigned = registeredUnsigned(['v1', 'v2', 'v3']);
      expect(finalRoll(unsigned, ELECTION, EID)).toBeNull();
      const oneOfficer = unsigned
        .append(signRoll('o1', ELECTION, EID, unsigned, 10))
        .append(signRoll('o1', ELECTION, EID, unsigned, 11));
      expect(finalRoll(oneOfficer, ELECTION, EID)).toBeNull();
      const forged = record({
        concept: key(ROLL_FINAL),
        author: 'mallory',
        stamp: 1,
        entity: `${EID}/roll`,
        refs: [{ role: 'seals', target: EID }],
        body: { election: EID, voters: ['v1', 'v2', 'v3'] },
      });
      expect(finalRoll(oneOfficer.append(forged), ELECTION, EID)).toBeNull();
      const sealed = oneOfficer.append(signRoll('o2', ELECTION, EID, oneOfficer, 12));
      expect(finalRoll(sealed, ELECTION, EID)).toEqual(['v1', 'v2', 'v3']);

      // The result seal: one officer's RESULT_SEAL, signed twice, leaves the result pending; and
      // without the witnessed close there is no tally for any seal to seal.
      const log = wholeElection({ v1: 'asha', v2: 'bimal', v3: 'bimal' });
      const roll = finalRoll(log, ELECTION, EID) as readonly string[];
      const t = tally(log, ELECTION, EID, roll);
      expect(t).not.toBeNull();
      const oneSeal = log.append(signResult('o1', ELECTION, EID, t as never, 31));
      expect(result(oneSeal, ELECTION, EID, roll).status).toBe('pending');
      const twice = oneSeal.append(signResult('o1', ELECTION, EID, t as never, 32));
      expect(result(twice, ELECTION, EID, roll).status).toBe('pending');
      expect(result(twice.append(signResult('o2', ELECTION, EID, t as never, 33)), ELECTION, EID, roll)).toMatchObject({
        status: 'sealed',
      });
      const unwitnessed = PenLog.of(
        log.records().filter(
          (r) =>
            !(r.concept === key(WITNESS_STAMP) && (r.body as { event?: string }).event === 'polls_closed'),
        ),
      );
      expect(result(unwitnessed, ELECTION, EID, roll).status).toBe('open');
    },
  );
});
