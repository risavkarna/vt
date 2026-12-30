/**
 * Which votes count, and that the answer stays put (ADR-0004 and ADR-0005, amendments of
 * 2026-12-28): a block counts when the election's witnesses stamped it in time, by both counting
 * paths; a sealed result lists its blocks and removals, so nothing that arrives later moves it; and
 * a device's consent and its removal may arrive in either order.
 */

import { generateSigningKey } from '@cosys/crypto';
import { PenLog, gen, type Rec } from '@cosys/meta';
import { expect } from 'vitest';

import { ASSOCIATION, RESULT_SEAL, RETRACTION, key, sharedRegistry } from '../../src/concepts';
import { result, signResult, tally, type BlockBody, type Tally } from '../../src/election/count';
import { judgeBlocks } from '../../src/election/countable';
import { sealVote } from '../../src/election/keys';
import { blockRecord, consentRecord } from '../../src/election/pool';
import { resultsOf } from '../../src/election/results';
import { stamp, stampBlock } from '../../src/election/witness';
import { userIdOf } from '../../src/governance/found';
import { record } from '../../src/records';
import { Directory, Signer } from '../../src/signing';
import { validate } from '../../src/validation';
import { EID, ELECTION, GROUP, HOLDERS, e, registered, stamps } from '../support/election';
import { formed } from '../support/formed';
import { forAll, keeps } from '../support/law';

const ROLL = ['v1', 'v2', 'v3', 'v4', 'v5', 'v6'];
const CLOSE = 30;

/** Polls closed at 30 and the key released, with no block yet. */
const base = ((): PenLog => {
  let log = registered(ROLL).appendAll(
    ['t1', 't2'].map((t) => stamp(t, EID, 'polls_closed', CLOSE)),
  );
  for (const h of HOLDERS.slice(0, 2)) log = log.append(h.release(log, CLOSE));
  return log;
})();

const sealedFor = (choice: string): string => sealVote(GROUP, EID, 'chair', choice);
const savedAs = (choice: string): string =>
  sealVote(
    GROUP,
    EID,
    'chair',
    JSON.stringify({ answers: [{ questionCode: 'chair', optionCodes: [choice] }] }),
  );
const block = (voters: readonly string[], at: number, vote = sealedFor): Rec<BlockBody> =>
  blockRecord(
    EID,
    'chair',
    formed(
      voters.map((voter) => ({ vote: vote('asha'), voter })),
      voters[0] as string,
      at,
    ),
  ) as Rec<BlockBody>;
const consents = (b: Rec<BlockBody>): Rec[] =>
  b.body.voters.map((v) => consentRecord(b, v, v, b.stamp));

const sealing = (log: PenLog, t: Tally, at: number): PenLog =>
  log.appendAll(['o1', 'o2'].map((o) => signResult(o, ELECTION, EID, t, at)));

/** What both paths say of a log: the script's tally and the daemon's results. */
const votesIn = (log: PenLog): { script: number; daemon: unknown } => ({
  script: Object.values(tally(log, ELECTION, EID, ROLL)?.counts.chair ?? {}).reduce(
    (a, b) => a + b,
    0,
  ),
  daemon: (resultsOf(log, EID) as { totals?: { valid: number } }).totals?.valid,
});

keeps(
  'E4',
  'a block no quorum of witnesses stamped before the close never counts, by either path',
  () => {
    const vote = (at: number) => block(['v4', 'v5', 'v6'], at, savedAs);
    const on = block(['v1', 'v2', 'v3'], 22, savedAs);
    const log = base.append(on).appendAll(consents(on)).appendAll(stamps(on.id, 22));
    const daemon = (l: PenLog): unknown => votesIn(l).daemon;
    expect(daemon(log)).toBe(3);

    // It says it was made in time, and no witness says so.
    const late = vote(29);
    const held = log.append(late).appendAll(consents(late));
    expect(daemon(held)).toBe(3);
    // One witness of the two it needs.
    expect(daemon(held.append(stampBlock('t1', late.id, 29)))).toBe(3);
    // Both, after the close.
    expect(daemon(held.appendAll(stamps(late.id, 35)))).toBe(3);
    // Both, in time.
    expect(daemon(held.appendAll(stamps(late.id, 29)))).toBe(6);

    // The script's tally draws the same line.
    const a = block(['v1', 'v2', 'v3'], 22);
    const b = block(['v4', 'v5', 'v6'], 29);
    const l = base.append(a).appendAll(stamps(a.id, 22)).append(b);
    expect(votesIn(l).script).toBe(3);
    expect(votesIn(l.appendAll(stamps(b.id, 35))).script).toBe(3);
    expect(votesIn(l.appendAll(stamps(b.id, 29))).script).toBe(6);
  },
);

keeps(
  'E5',
  'a sealed result names the blocks that count, so no record that arrives later moves it',
  () => {
    const a = block(['v1', 'v2', 'v3'], 22);
    const b = block(['v4', 'v5', 'v6'], 29);
    const log = base.append(a).appendAll(stamps(a.id, 22));
    const t = tally(log, ELECTION, EID, ROLL) as Tally;
    const sealed = sealing(log, t, 31);
    const before = result(sealed, ELECTION, EID, ROLL);
    if (before.status !== 'sealed') throw new Error('not sealed');

    // A block the officers had not received, with stamps in time: it would have counted. The list
    // is signed, so it does not.
    const later = [b, ...consents(b), ...stamps(b.id, 29), stamp('t3', EID, 'polls_closed', 25)];
    const runs = forAll(
      'late records leave a sealed result as it was',
      gen.array(gen.int(0, later.length - 1), 6),
      (picks) => {
        const after = result(
          sealed.appendAll(picks.map((i) => later[i] as Rec)),
          ELECTION,
          EID,
          ROLL,
        );
        return (
          after.status === 'sealed' &&
          JSON.stringify(after.tally.counts) === JSON.stringify(before.tally.counts)
        );
      },
      { runs: 40 },
    );
    expect(runs).toBe(40);

    // Two lists, each signed by a quorum, is a conflict nobody can order: neither stands.
    const other = tally(log.appendAll(later), ELECTION, EID, ROLL) as Tally;
    expect(other.blocks).toHaveLength(2);
    const conflict = log
      .appendAll(later)
      .appendAll([
        ...['o1', 'o2'].map((o) => signResult(o, ELECTION, EID, t, 31)),
        ...['o2', 'o3'].map((o) => signResult(o, ELECTION, EID, other, 32)),
      ]);
    expect(conflict.ofConcept(key(RESULT_SEAL))).toHaveLength(4);
    expect(result(conflict, ELECTION, EID, ROLL).status).not.toBe('sealed');
  },
);

keeps(
  'H6',
  'a consent and the removal of the device that signed it may arrive in either order',
  () => {
    const directory = new Directory();
    const secret = generateSigningKey();
    const deviceKey = new Signer('p', 'person', secret).key;
    const device = new Signer(userIdOf(deviceKey), 'person', secret);
    directory.add(device.name, device.key, 'person');
    const door = { concepts: sharedRegistry(), directory };
    const association = record({
      concept: key(ASSOCIATION),
      author: 'o1',
      stamp: 1,
      entity: `assoc/${EID}/v1`,
      body: { registrant: 'v1', deviceKey, expiration: new Date(2030, 0, 1).toISOString() },
    });
    const removed = (at: number): Rec =>
      record({
        concept: key(RETRACTION),
        author: 'o1',
        stamp: at,
        entity: `${association.entity}/retraction`,
        refs: [{ role: 'retracts', target: association.id }],
        body: {},
      });
    const b = block(['v1', 'v2', 'v3'], 22);
    const consent = device.sign(consentRecord(b, 'v1', device.name, 22));
    const held = PenLog.of<unknown>([e, b, association]);
    // The door answers the same whichever came first.
    expect(validate(consent, held, door)).toBe('valid');
    expect(validate(consent, held.append(removed(25)), door)).toBe('valid');
    // A device never associated is not refused for good, and is in no view until it is.
    expect(validate(consent, PenLog.of<unknown>([e, b]), door)).toMatchObject({
      pending: expect.stringContaining('no association of v1') as string,
    });

    // Which consents count is read from the whole log: a removal before the block was witnessed
    // takes the vote out, one after it does not, in any order of arrival.
    const records = [b, association, consent, ...consents(b).slice(1), ...stamps(b.id, 23)];
    const stateWith = (removal: Rec, order: readonly Rec[]): string | undefined =>
      judgeBlocks(base.appendAll([...order, removal]), ELECTION, EID, CLOSE)[0]?.state;
    for (const order of [records, [...records].reverse()]) {
      expect(stateWith(removed(25), order)).toBe('counts');
      expect(stateWith(removed(20), order)).toBe('incomplete');
    }
  },
);
