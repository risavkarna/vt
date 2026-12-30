/**
 * The election fixture the law tests run against: one election, its key ceremony, a registered
 * roll, and a whole election from drafts to a sealed and anchored tally.
 *
 * Kept here so the law files share one setup. The records are the production path (`VoterDevice`,
 * `formBlocks`, `Keyholder`), not hand-built shapes, except where a test deliberately builds a
 * malformed record to check a refusal.
 *
 * @module
 */

import { PenLog, type Rec } from '@cosys/meta';

import { createElection, type ElectionBody } from '../../src/election/election';
import { formBlocks, type BlockBody, type Pooled } from '../../src/election/count';
import { Keyholder, electionKey, releasedSecret } from '../../src/election/keys';
import { decide, finalRoll, requestRegistration, signRoll } from '../../src/election/registration';
import { VoterDevice, type FinalBody } from '../../src/election/vote';
import { stamp, stampBlock } from '../../src/election/witness';

export const ELECTION: ElectionBody = {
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

export const e = createElection('o1', 1, ELECTION);
export const EID = e.id;

/** Runs the keyholders' DKG through records until the election key is ready (plan track 4). */
function runKeys(base: PenLog): { log: PenLog; holders: Keyholder[] } {
  const holders = ELECTION.keyholders.map((k) => new Keyholder(k, ELECTION, EID));
  let log = base;
  for (let round = 0; round < 6 && !electionKey(log, ELECTION, EID); round++)
    for (const h of holders) log = log.appendAll(h.step(log, 5));
  if (!electionKey(log, ELECTION, EID)) throw new Error('the DKG did not finish');
  return { log, holders };
}

export const KEYED = runKeys(PenLog.of<unknown>([e]));
export const GROUP = (electionKey(KEYED.log, ELECTION, EID) as { groupKey: string }).groupKey;
export const HOLDERS = KEYED.holders;

/** The secret k1 and k2 release once polls closed are witnessed, for reading sealed votes in tests. */
export function testSecret(): Uint8Array {
  let log = KEYED.log
    .append(stamp('t1', EID, 'polls_closed', 30))
    .append(stamp('t2', EID, 'polls_closed', 30));
  for (const h of HOLDERS.slice(0, 2)) log = log.append(h.release(log, 30));
  return releasedSecret(log, ELECTION, EID) as Uint8Array;
}

/** The log a voter's devices see at the drafted close: two declared TSA stamps. */
export const CLOSED = PenLog.of<unknown>([
  e,
  stamp('t1', EID, 'drafts_close', 20),
  stamp('t2', EID, 'drafts_close', 20),
]);

/** Registers voters, approving each with two officers, and seals the roll with o1 and o2. */
export function registered(voters: readonly string[]): PenLog {
  let log = KEYED.log;
  for (const v of voters) {
    const req = requestRegistration(v, EID, 2);
    log = log
      .append(req)
      .append(decide('o1', ELECTION, req, 'a', 3))
      .append(decide('o2', ELECTION, req, 'a', 3));
  }
  for (const o of ['o1', 'o2']) log = log.append(signRoll(o, ELECTION, EID, log, 10));
  return log;
}

/** One voter's devices, each with a draft for the choice, ready for the witnessed close. */
export function deviceFor(voter: string, choice: string): VoterDevice {
  const d = new VoterDevice(voter, ELECTION, EID);
  d.draft('chair', 'asha', 11);
  d.draft('chair', choice, 12);
  d.observe(CLOSED);
  return d;
}

/** A quorum of the election's TSAs stamping a block at `at`. */
export const stamps = (block: string, at: number): Rec[] =>
  ['t1', 't2'].map((t) => stampBlock(t, block, at));

/** The whole casting path: drafts, the witnessed close, finals, pools, the tally and its seal. */
export interface Cast {
  readonly log: PenLog;
  readonly roll: readonly string[];
  readonly devices: readonly VoterDevice[];
  readonly finals: readonly Rec<FinalBody>[];
  readonly pooled: Pooled;
  readonly blocks: readonly Rec<BlockBody>[];
}

export function castElection(
  choices: Readonly<Record<string, string>>,
  at = ELECTION.castingOpens,
  witnessed = true,
): Cast {
  const voters = Object.keys(choices);
  let log = registered(voters);
  const roll = finalRoll(log, ELECTION, EID) as readonly string[];
  const devices = voters.map((v) => deviceFor(v, choices[v] as string));
  for (const d of devices) d.observe(log);
  const finals = devices.map((d) => d.finalVote('chair', GROUP) as Rec<FinalBody>);
  const pooled = formBlocks(finals, ELECTION, EID, roll, at);
  log = log.appendAll(pooled.blocks);
  // Two declared TSAs stamp each block as it arrives, so it counts (law E4).
  if (witnessed) for (const b of pooled.blocks) log = log.appendAll(stamps(b.id, at));
  return { log, roll, devices, finals, pooled, blocks: pooled.blocks };
}

/** A whole election: register, draft, close, cast together, count together, seal, anchor. */
export function wholeElection(choices: Readonly<Record<string, string>>): PenLog {
  let { log } = castElection(choices);
  log = log
    .append(stamp('t2', EID, 'polls_closed', 30))
    .append(stamp('t3', EID, 'polls_closed', 30));
  for (const h of HOLDERS.slice(0, 2)) log = log.append(h.release(log, 30));
  return log;
}
