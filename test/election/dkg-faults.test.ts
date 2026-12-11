/**
 * The DKG when something goes wrong (plan task 4.1; upstream `dkg-evaluator.ts` rules 5, 8 and 10):
 * a dealer whose share does not check is complained about, the attempt ends, the dealer is left out
 * and the rest start again; a false complaint leaves out the complainant; too few keyholders, or
 * `DKG_MAX_ATTEMPTS` attempts ended, fail the DKG; a silent keyholder is flagged, never removed.
 */

import { sealTo, transportKeyPair } from '@cosys/crypto';
import { PenLog, forAll, gen, type Rec } from '@cosys/meta';
import { describe, expect, it } from 'vitest';

import { DKG_COMPLAINT, DKG_SHARE, key } from '../../src/concepts';
import { createElection, type ElectionBody } from '../../src/election/election';
import {
  DKG_MAX_ATTEMPTS,
  DKG_ROUND_MS,
  Keyholder,
  SHARE_INFO,
  electionKey,
  keyPhase,
  releasedSecret,
  type ComplaintBody,
  type ShareBody,
} from '../../src/election/keys';
import { stamp } from '../../src/election/witness';
import { record } from '../../src/records';
import { keeps } from '../support/law';

const base = (keyholders: string[], need: number): ElectionBody => ({
  title: 'Board 2027',
  officers: ['o1', 'o2', 'o3'],
  officerNeed: 2,
  tsas: ['t1', 't2', 't3'],
  tsaNeed: 2,
  keyholders,
  keyholderNeed: need,
  ballots: [{ id: 'chair', options: ['asha', 'bimal'] }],
  registrationEnds: 10,
  draftsClose: 20,
  castingOpens: 21,
  castingCloses: 30,
});

/** Steps every keyholder until nobody owes anything, passing each new log through `edit`. */
function run(
  e: ElectionBody,
  id: string,
  log: PenLog,
  holders: Keyholder[],
  edit: (log: PenLog) => PenLog = (l) => l,
): PenLog {
  for (let i = 0; i < 20; i++) {
    let moved = false;
    for (const h of holders) {
      const due = h.step(log, 5 + i);
      if (due.length > 0) moved = true;
      log = edit(log.appendAll(due));
    }
    if (!moved) break;
  }
  return log;
}

/** Replaces `from`'s share to `to` in attempt 1 with one that opens to a value its commitment does not fix. */
function forgeShare(from: string, to: string, id: string) {
  let done = false;
  return (log: PenLog): PenLog => {
    if (done) return log;
    const honest = log
      .records()
      .find(
        (r) =>
          r.concept === key(DKG_SHARE) &&
          r.author === from &&
          (r.body as ShareBody).to === to &&
          (r.body as ShareBody).attempt === 1,
      ) as Rec<ShareBody> | undefined;
    if (!honest) return log;
    done = true;
    const commitment = log
      .records()
      .find(
        (r) =>
          r.concept === 'dkg_commitment@1' &&
          r.author === to &&
          (r.body as { attempt: number }).attempt === 1,
      ) as Rec<{ transportKey: string }>;
    const forged = record<ShareBody>({
      concept: key(DKG_SHARE),
      author: from,
      stamp: honest.stamp,
      entity: honest.entity,
      body: {
        ...honest.body,
        box: sealTo(
          commitment.body.transportKey,
          new TextEncoder().encode('01'.repeat(32)),
          SHARE_INFO,
        ),
      },
    });
    return PenLog.of<unknown>([...log.records().filter((r) => r.id !== honest.id), forged]);
  };
}

const complaint = (by: string, against: string, attempt: number, id: string): Rec<ComplaintBody> =>
  record<ComplaintBody>({
    concept: key(DKG_COMPLAINT),
    author: by,
    stamp: 7,
    entity: `${id}/dkg/${attempt}/complaint/${by}/${against}`,
    body: { election: id, attempt, against, transportSecret: transportKeyPair().secret },
  });

describe('the DKG when something goes wrong', () => {
  keeps(
    'F7',
    'a dealer whose share does not check is complained about, left out, and the rest make the key',
    () => {
      const E = base(['k1', 'k2', 'k3'], 2);
      const el = createElection('o1', 1, E);
      const holders = E.keyholders.map((k) => new Keyholder(k, E, el.id));
      const log = run(E, el.id, PenLog.of<unknown>([el]), holders, forgeShare('k1', 'k2', el.id));
      const complaints = log.records().filter((r) => r.concept === key(DKG_COMPLAINT));
      expect(complaints.map((r) => [r.author, (r.body as ComplaintBody).against])).toEqual([
        ['k2', 'k1'],
      ]);
      const p = keyPhase(log, E, el.id);
      expect(p).toMatchObject({ phase: 'ready', attempt: 2, participants: ['k2', 'k3'] });
      // The key works: the two that are left release, and their shares rebuild it.
      let closed = log
        .append(stamp('t1', el.id, 'polls_closed', 30))
        .append(stamp('t2', el.id, 'polls_closed', 30));
      for (const h of holders.slice(1)) closed = closed.append(h.release(closed, 30));
      expect(releasedSecret(closed, E, el.id)).not.toBeNull();
      // k1 holds no share of the key that was made, so it has nothing to release.
      expect(() => holders[0]!.release(closed, 30)).toThrow('no share');
      // The same records in any order give the same phase.
      const recs = log.records().filter((r) => r.id !== el.id);
      forAll(
        'phase with a complaint is order-free',
        gen.int(0, 1_000_000),
        (seed) => {
          let x = seed;
          const shuffled = [...recs].sort(() => ((x = (x * 1103515245 + 12345) % 2 ** 31) % 3) - 1);
          return (
            JSON.stringify(keyPhase(PenLog.of<unknown>([el, ...shuffled]), E, el.id)) ===
            JSON.stringify(p)
          );
        },
        { runs: 30 },
      );
    },
  );

  keeps('F7', 'a complaint that does not hold leaves out the complainant', () => {
    const E = base(['k1', 'k2', 'k3'], 2);
    const el = createElection('o1', 1, E);
    const holders = E.keyholders.map((k) => new Keyholder(k, E, el.id));
    let log = PenLog.of<unknown>([el]);
    for (let i = 0; i < 2; i++) for (const h of holders) log = log.appendAll(h.step(log, 5));
    // Every share is out; k3 complains about k2 with a secret that is not its own.
    log = log.append(complaint('k3', 'k2', 1, el.id));
    log = run(E, el.id, log, holders);
    expect(keyPhase(log, E, el.id)).toMatchObject({
      phase: 'ready',
      attempt: 2,
      participants: ['k1', 'k2'],
    });
  });

  it('fails when too few keyholders are left to reach k', () => {
    const E = base(['k1', 'k2', 'k3'], 3);
    const el = createElection('o1', 1, E);
    const log = PenLog.of<unknown>([el, complaint('k3', 'k1', 1, el.id)]);
    expect(keyPhase(log, E, el.id)).toMatchObject({ phase: 'failed', left: ['k1', 'k2'] });
    expect(electionKey(log, E, el.id)).toBeNull();
  });

  it(`fails after ${DKG_MAX_ATTEMPTS} attempts that each end in a complaint`, () => {
    const E = base(['k1', 'k2', 'k3', 'k4', 'k5', 'k6'], 2);
    const el = createElection('o1', 1, E);
    const log = PenLog.of<unknown>([
      el,
      complaint('k1', 'k6', 1, el.id),
      complaint('k2', 'k6', 2, el.id),
      complaint('k3', 'k6', 3, el.id),
    ]);
    expect(keyPhase(log, E, el.id)).toMatchObject({
      phase: 'failed',
      reason: `every one of ${DKG_MAX_ATTEMPTS} attempts ended in a complaint`,
      left: ['k4', 'k5', 'k6'],
    });
  });

  it('flags a keyholder silent past the round deadline, and does nothing else', () => {
    const E = base(['k1', 'k2', 'k3'], 2);
    const el = createElection('o1', 1, E);
    const holders = E.keyholders.map((k) => new Keyholder(k, E, el.id));
    let log = PenLog.of<unknown>([el]);
    for (const h of holders.slice(0, 2)) log = log.appendAll(h.step(log, 5));
    expect(keyPhase(log, E, el.id, 1 + DKG_ROUND_MS)).toMatchObject({
      phase: 'committing',
      waiting: ['k3'],
      late: [],
    });
    const late = keyPhase(log, E, el.id, 2 + DKG_ROUND_MS);
    expect(late).toMatchObject({ phase: 'committing', waiting: ['k3'], late: ['k3'] });
    // An election may set its own deadline.
    const quick = { ...E, dkgRoundMs: 1000 };
    expect(keyPhase(log, quick, el.id, 2000)).toMatchObject({ late: ['k3'] });
    // Late is a flag: k3 can still commit, and the key is made with everyone.
    log = run(E, el.id, log, holders);
    expect(keyPhase(log, E, el.id)).toMatchObject({
      phase: 'ready',
      attempt: 1,
      participants: ['k1', 'k2', 'k3'],
    });
  });
});
