import { describe, expect, it } from 'vitest';

import { forAll, keeps } from '../support/law';

import { PenLog, draftLeak, gen, type Rec } from '@cosys/meta';

import { FINAL_VOTE, VOTE_BLOCK, sharedRegistry, key, voteDraft } from '../../src/concepts';
import {
  createElection,
  draftWindow,
  electionRefusal,
  type ElectionBody,
} from '../../src/election/election';
import {
  POOL_MAX,
  POOL_MIN,
  anchor,
  anchorsMatch,
  formBlocks,
  result,
  signResult,
  tally,
} from '../../src/election/count';
import {
  approved,
  decide,
  finalRoll,
  requestRegistration,
  signRoll,
  status,
} from '../../src/election/registration';
import {
  Keyholder,
  electionKey,
  keyPhase,
  openVote,
  releasedSecret,
  sealVote,
} from '../../src/election/keys';
import { VoterDevice } from '../../src/election/vote';
import { stamp, witnessedAt, stampBlock } from '../../src/election/witness';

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

/** Runs the keyholders' DKG through records until the election key is ready (plan track 4). */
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
const HOLDERS = KEYED.holders;

/** The secret k1 and k2 release once polls closed are witnessed, for reading sealed votes in tests. */
function testSecret(): Uint8Array {
  let log = KEYED.log
    .append(stamp('t1', EID, 'polls_closed', 30))
    .append(stamp('t2', EID, 'polls_closed', 30));
  for (const h of HOLDERS.slice(0, 2)) log = log.append(h.release(log, 30));
  return releasedSecret(log, ELECTION, EID) as Uint8Array;
}

/** Registers voters, approving each with two officers, and seals the roll with o1 and o2. */
function registered(voters: readonly string[]): PenLog {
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

describe('the election record', () => {
  it('refuses a malformed timeline, officer rule or ballot', () => {
    expect(electionRefusal(ELECTION)).toBeNull();
    expect(electionRefusal({ ...ELECTION, castingOpens: 19 })).toMatch(/times run/);
    expect(electionRefusal({ ...ELECTION, officerNeed: 4 })).toMatch(/officers/);
    expect(electionRefusal({ ...ELECTION, tsaNeed: 0 })).toMatch(/TSAs/);
    expect(electionRefusal({ ...ELECTION, ballots: [{ id: 'x', options: ['a'] }] })).toMatch(
      /two options/,
    );
    expect(() => createElection('mallory', 1, ELECTION)).toThrow(/not one of/);
  });
});

describe('registration as records (ADR-0001, B4, E2)', () => {
  it('a request stays as it was; status is a fold of decisions', () => {
    const req = requestRegistration('v1', EID, 2);
    let log = PenLog.of<unknown>([e, req]);
    expect(status(log, ELECTION, EID, 'v1')).toBe('p');
    log = log.append(decide('o1', ELECTION, req, 'a', 3));
    expect(status(log, ELECTION, EID, 'v1')).toBe('p');
    log = log.append(decide('o3', ELECTION, req, 'a', 3));
    expect(status(log, ELECTION, EID, 'v1')).toBe('a');
    log = log.append(decide('o2', ELECTION, req, 'r', 4));
    expect(status(log, ELECTION, EID, 'v1')).toBe('disputed');
    expect(log.get(req.id)).toEqual(req);
    expect(() => decide('mallory', ELECTION, req, 'a', 5)).toThrow(/not an officer/);
  });

  keeps(
    'E2',
    'once a quorum seals the roll, later approvals and later roll signatures do not change it',
    () => {
      const base = registered(['v1', 'v2', 'v3']);
      expect(finalRoll(base, ELECTION, EID)).toEqual(['v1', 'v2', 'v3']);
      forAll(
        'roll final is stable',
        gen.array(gen.pick(['v4', 'v5', 'v6']), 3),
        (late) => {
          let log = base;
          for (const v of late) {
            const req = requestRegistration(v, EID, 11);
            log = log
              .append(req)
              .append(decide('o1', ELECTION, req, 'a', 12))
              .append(decide('o3', ELECTION, req, 'a', 12));
          }
          for (const o of ['o1', 'o3']) log = log.append(signRoll(o, ELECTION, EID, log, 13));
          return (
            JSON.stringify(finalRoll(log, ELECTION, EID)) === JSON.stringify(['v1', 'v2', 'v3'])
          );
        },
        { runs: 50 },
      );
    },
  );

  it('no roll before a quorum signs', () => {
    const req = requestRegistration('v1', EID, 2);
    const log = PenLog.of<unknown>([
      e,
      req,
      decide('o1', ELECTION, req, 'a', 3),
      decide('o2', ELECTION, req, 'a', 3),
    ]);
    expect(approved(log, ELECTION, EID)).toEqual(['v1']);
    expect(finalRoll(log.append(signRoll('o1', ELECTION, EID, log, 10)), ELECTION, EID)).toBeNull();
  });
});

describe('witnessed time (ADR-0003, T6)', () => {
  keeps(
    'T6',
    'closes only with enough declared TSAs, at the need-th earliest stamp',
    () => {
      let log = PenLog.of<unknown>([e]);
      log = log.append(stamp('t1', EID, 'drafts_close', 20));
      expect(witnessedAt(log, ELECTION, EID, 'drafts_close')).toBeNull();
      log = log.append(stamp('mallory', EID, 'drafts_close', 5));
      expect(witnessedAt(log, ELECTION, EID, 'drafts_close')).toBeNull();
      log = log.append(stamp('t3', EID, 'drafts_close', 22));
      expect(witnessedAt(log, ELECTION, EID, 'drafts_close')).toBe(22);
    },
  );
});

describe('the vote on the voter’s devices (ADR-0005)', () => {
  const closedLog = PenLog.of<unknown>([
    e,
    stamp('t1', EID, 'drafts_close', 20),
    stamp('t2', EID, 'drafts_close', 20),
  ]);

  it('a new draft strikes the live one; nothing is erased (T2)', () => {
    const d = new VoterDevice('v1', ELECTION, EID);
    const a = d.draft('chair', 'asha', 11);
    const b = d.draft('chair', 'bimal', 12);
    expect(b.refs).toEqual([{ role: 'strikes', target: a.id }]);
    expect(d.liveDraft('chair')?.body.choice).toBe('bimal');
    expect(d.drafts().map((r) => r.id)).toEqual([a.id, b.id]);
    expect(() => d.draft('chair', 'carol', 13)).toThrow(/not an option/);
  });

  keeps(
    'T3',
    'after the witnessed close no strike-out or new draft is admitted',
    () => {
      const d = new VoterDevice('v1', ELECTION, EID);
      d.draft('chair', 'asha', 11);
      expect(d.finalVote('chair', GROUP)).toBeNull();
      expect(d.observe(PenLog.of<unknown>([e, stamp('t1', EID, 'drafts_close', 20)]))).toBe(false);
      expect(d.observe(closedLog)).toBe(true);
      expect(() => d.draft('chair', 'bimal', 21)).toThrow(/closed/);
      // A device that has not yet seen the close can still write; the close is witnessed time,
      // not the writer's clock.
      const late = new VoterDevice('v1', ELECTION, EID);
      late.draft('chair', 'asha', 11);
      expect(() => late.draft('chair', 'bimal', 21)).not.toThrow();
      late.observe(closedLog);
      expect(() => late.draft('chair', 'bimal', 22)).toThrow(/closed/);
    },
  );

keeps(
    'T8',
    'the final vote is the live draft at the close, names no draft, and opens only for its ballot',
    () => {
      const d = new VoterDevice('v1', ELECTION, EID);
      d.draft('chair', 'asha', 11);
      d.observe(closedLog);
      const f = d.finalVote('chair', GROUP) as Rec<{ sealed: string }>;
      expect(f).toMatchObject({ concept: key(FINAL_VOTE), refs: [], body: { ballot: 'chair' } });
      expect(JSON.stringify(f)).not.toContain('asha');
      expect(openVote(testSecret(), f.body.sealed, EID, 'chair')).toBe('asha');
      expect(openVote(testSecret(), f.body.sealed, EID, 'treasurer')).toBeNull();
    },
  );

  keeps(
    'T4',
    'the live draft is the latest unstruck one, on every device, whatever order they sync in',
    () => {
      const step = gen.tuple(gen.pick([0, 1]), gen.pick(['asha', 'bimal']));
      forAll(
        'live draft agrees across devices',
        gen.array(step, 6),
        (steps) => {
          const [a, b] = [
            new VoterDevice('v1', ELECTION, EID),
            new VoterDevice('v1', ELECTION, EID),
          ];
          let t = 11;
          for (const [dev, choice] of steps) (dev === 0 ? a : b).draft('chair', choice, t++);
          a.syncWith(b);
          // What T4 names: the latest version that no other strikes, read off the records alone.
          const drafts = a.drafts();
          const struck = new Set(drafts.flatMap((d) => d.refs.map((l) => l.target)));
          const latest = drafts
            .filter((d) => !struck.has(d.id))
            .sort((x, y) => y.stamp - x.stamp || (x.id < y.id ? 1 : -1))[0];
          return (
            a.liveDraft('chair')?.id === b.liveDraft('chair')?.id &&
            a.liveDraft('chair')?.id === latest?.id
          );
        },
        { runs: 100 },
      );
    },
  );

  keeps(
    'T5',
    'once a device has closed, a later draft synced from another device changes nothing',
    () => {
      for (const later of ['asha', 'bimal'] as const) {
        for (const at of [25, 26, 30]) {
          const a = new VoterDevice('v1', ELECTION, EID);
          const b = new VoterDevice('v1', ELECTION, EID);
          a.draft('chair', 'asha', 11);
          a.syncWith(b);
          a.observe(closedLog);
          b.draft('chair', later, at); // b had not seen the close yet
          a.syncWith(b);
          expect(a.liveDraft('chair')?.body.choice).toBe('asha');
          const f = a.finalVote('chair', GROUP);
          expect(openVote(testSecret(), f?.body.sealed ?? '', EID, 'chair')).toBe('asha');
        }
      }
    },
  );

  it('drafts sync only between one voter’s own devices', () => {
    expect(() =>
      new VoterDevice('v1', ELECTION, EID).syncWith(new VoterDevice('v2', ELECTION, EID)),
    ).toThrow(/own devices/);
  });
});

/** A whole election: register, draft, close, cast together, count together, seal, anchor. */
function election(choices: Readonly<Record<string, string>>): PenLog {
  const voters = Object.keys(choices);
  let log = registered(voters);
  const roll = finalRoll(log, ELECTION, EID) as readonly string[];
  const devices = voters.map((v) => new VoterDevice(v, ELECTION, EID));
  devices.forEach((d) => {
    d.draft('chair', 'asha', 11);
    d.draft('chair', choices[d.voter] as string, 12);
  });
  log = log
    .append(stamp('t1', EID, 'drafts_close', 20))
    .append(stamp('t2', EID, 'drafts_close', 20));
  devices.forEach((d) => d.observe(log));
  const finals = devices.map((d) => d.finalVote('chair', GROUP) as Rec<never>);
  const { blocks, refused } = formBlocks(finals, ELECTION, EID, roll, 21);
  expect(refused).toEqual([]);
  log = log.appendAll(blocks);
  for (const b of blocks) for (const t of ['t1', 't2']) log = log.append(stampBlock(t, b.id, 21));
  log = log
    .append(stamp('t2', EID, 'polls_closed', 30))
    .append(stamp('t3', EID, 'polls_closed', 30));
  for (const h of HOLDERS.slice(0, 2)) log = log.append(h.release(log, 30));
  return log;
}

describe('cast together, counted together (ADR-0004, ADR-0005)', () => {
  keeps(
    'T8',
    'a whole election: one final vote per registrant, a sealed tally, and a matching anchor',
    () => {
      const log = election({ v1: 'asha', v2: 'bimal', v3: 'bimal', v4: 'bimal' });
      const roll = finalRoll(log, ELECTION, EID) as readonly string[];
      const t = tally(log, ELECTION, EID, roll);
      expect(t?.counts).toEqual({ chair: { asha: 1, bimal: 3 } });
      expect(result(log, ELECTION, EID, roll).status).toBe('pending');
      const one = log.append(signResult('o1', ELECTION, EID, t as never, 31));
      expect(result(one, ELECTION, EID, roll).status).toBe('pending');
      const two = one.append(signResult('o3', ELECTION, EID, t as never, 31));
      expect(result(two, ELECTION, EID, roll)).toMatchObject({ status: 'sealed' });
      const anchored = two.append(anchor('o1', EID, two, 'test-store', 32));
      expect(anchorsMatch(anchored, EID)).toBe(true);
    },
  );

  keeps(
    'F4',
    'every voter in a committed block can find that block in the log they hold',
    () => {
      forAll(
        'F4 receipt',
        gen.array(gen.pick(['asha', 'bimal'] as const) as never, 4),
        (picks) => {
          if (picks.length !== 4) return true; // the shrinker's floor, not a case
          const voters = ['v1', 'v2', 'v3', 'v4'];
          const choices: Record<string, string> = {};
          voters.forEach((v, i) => (choices[v] = picks[i] as string));
          const log = election(choices);
          const blocks = log.records().filter((r) => r.concept === key(VOTE_BLOCK));
          // The receipt search a voter makes: scan the log for this election's block naming them.
          const find = (voter: string) =>
            log
              .records()
              .find(
                (r) =>
                  r.concept === key(VOTE_BLOCK) &&
                  (r.body as { election: string }).election === EID &&
                  ((r.body as { voters: readonly string[] }).voters as readonly string[]).includes(
                    voter,
                  ),
              );
          return (
            blocks.length > 0 &&
            blocks.every((b) =>
              ((b.body as { voters: readonly string[] }).voters as readonly string[]).every(
                (v) => find(v)?.id === b.id,
              ),
            )
          );
        },
        { seed: 3, runs: 40 },
      );
    },
  );

  it('law T9: the shared log holds no draft and no final vote, and the shared registry refuses them', () => {
    const log = election({ v1: 'asha', v2: 'bimal', v3: 'bimal' });
    const reg = sharedRegistry();
    expect(log.records().every((r) => reg.admits(r))).toBe(true);
    expect(draftLeak(log, key(voteDraft(draftWindow(ELECTION))))).toBeNull();
    const d = new VoterDevice('v1', ELECTION, EID);
    const draft = d.draft('chair', 'asha', 11);
    expect(reg.refusal(draft)).toMatch(/undeclared concept/);
    d.observe(
      PenLog.of<unknown>([
        stamp('t1', EID, 'drafts_close', 20),
        stamp('t2', EID, 'drafts_close', 20),
      ]),
    );
    expect(reg.refusal(d.finalVote('chair', GROUP) as never)).toMatch(/undeclared concept/);
  });

  keeps(
    'E4',
    'no tally before polls close are witnessed',
    () => {
      const log = registered(['v1', 'v2', 'v3']);
      expect(tally(log, ELECTION, EID, ['v1', 'v2', 'v3'])).toBeNull();
      expect(result(log, ELECTION, EID, ['v1', 'v2', 'v3']).status).toBe('open');
    },
  );

  it('refuses casting outside the period, off the roll, and too few to pool', () => {
    const finals = ['v1', 'v2', 'v3'].map((v) => {
      const d = new VoterDevice(v, ELECTION, EID);
      d.draft('chair', 'asha', 11);
      d.observe(
        PenLog.of<unknown>([
          stamp('t1', EID, 'drafts_close', 20),
          stamp('t2', EID, 'drafts_close', 20),
        ]),
      );
      return d.finalVote('chair', GROUP) as never;
    });
    expect(formBlocks(finals, ELECTION, EID, ['v1', 'v2', 'v3'], 30).refused[0]?.reason).toMatch(
      /casting period/,
    );
    expect(
      formBlocks(finals, ELECTION, EID, ['v1', 'v2'], 21).refused.map((x) => x.reason),
    ).toContain('not on the final roll');
    expect(
      formBlocks(finals.slice(0, 2), ELECTION, EID, ['v1', 'v2'], 21).refused[0]?.reason,
    ).toMatch(/fewer than/);
  });

  keeps(
    'F3',
    `pools hold ${POOL_MIN} to ${POOL_MAX} votes, every voter in exactly one block, votes equal voters`,
    () => {
      forAll(
        'pool sizes',
        gen.int(POOL_MIN, 70),
        (n) => {
          const voters = Array.from({ length: n }, (_, i) => `v${i}`);
          const finals = voters.map((v) => ({
            id: `f-${v}`,
            concept: key(FINAL_VOTE),
            author: v,
            stamp: 21,
            entity: `${EID}/chair`,
            refs: [],
            body: { election: EID, ballot: 'chair', sealed: 'x' },
          }));
          const { blocks, refused } = formBlocks(finals, ELECTION, EID, voters, 21);
          const all = blocks.flatMap((b) => b.body.voters).sort();
          return (
            refused.length === 0 &&
            blocks.every(
              (b) => b.body.voters.length >= POOL_MIN && b.body.voters.length <= POOL_MAX,
            ) &&
            blocks.every((b) => b.body.votes.length === b.body.voters.length) &&
            JSON.stringify(all) === JSON.stringify([...voters].sort())
          );
        },
        { runs: 60 },
      );
    },
  );

  keeps(
    'B3',
    'the tally does not depend on the order records arrive in, or on one arriving twice',
    () => {
      const log = election({ v1: 'asha', v2: 'bimal', v3: 'bimal', v4: 'asha', v5: 'bimal' });
      const roll = finalRoll(log, ELECTION, EID) as readonly string[];
      const recs = log.records();
      forAll(
        'tally order and duplicate free',
        (r) => [...recs, ...recs.filter(() => r() < 0.3)].sort(() => r() - 0.5),
        (shuffled) =>
          JSON.stringify(tally(PenLog.of(shuffled), ELECTION, EID, roll)) ===
          JSON.stringify(tally(log, ELECTION, EID, roll)),
        { runs: 30 },
      );
    },
  );

  it('a block with a voter already counted is excluded and the voter is listed as disputed', () => {
    const log = election({ v1: 'asha', v2: 'bimal', v3: 'bimal' });
    const roll = finalRoll(log, ELECTION, EID) as readonly string[];
    const dup = {
      id: 'dup',
      concept: 'vote_block@1',
      author: 'v1',
      stamp: 22,
      entity: `${EID}/chair/block`,
      refs: [],
      body: {
        election: EID,
        ballot: 'chair',
        votes: [0, 1, 2].map(() => sealVote(GROUP, EID, 'chair', 'asha')).sort(),
        voters: ['v1', 'v2', 'v3'],
      },
    };
    const both = log.append(dup).appendAll(['t1', 't2'].map((x) => stampBlock(x, dup.id, 22)));
    const t = tally(both, ELECTION, EID, roll);
    expect(t?.counts).toEqual({ chair: { asha: 1, bimal: 2 } });
    expect(t?.disputed).toEqual(['v1', 'v2', 'v3']);
  });
});

describe('the election key (plan track 4)', () => {
  keeps(
    'F7',
    'the key exists only when every keyholder states the same one, and the phase is a fold of the records in any order',
    () => {
      const recs = KEYED.log.records().filter((r) => r.id !== e.id);
      forAll(
        'DKG phase is order-free',
        gen.int(0, 1_000_000),
        (seed) => {
          let x = seed;
          const shuffled = [...recs].sort(() => ((x = (x * 1103515245 + 12345) % 2 ** 31) % 3) - 1);
          const log = PenLog.of<unknown>([e, ...shuffled]);
          return (
            JSON.stringify(keyPhase(log, ELECTION, EID)) ===
            JSON.stringify(keyPhase(KEYED.log, ELECTION, EID))
          );
        },
        { runs: 50 },
      );
      expect(keyPhase(KEYED.log, ELECTION, EID).phase).toBe('ready');
      // Without one keyholder's statement there is no key yet.
      const lastKey = recs.filter((r) => r.concept === 'election_key@1')[0] as Rec;
      const missing = PenLog.of<unknown>([e, ...recs.filter((r) => r.id !== lastKey.id)]);
      expect(electionKey(missing, ELECTION, EID)).toBeNull();
      expect(keyPhase(missing, ELECTION, EID)).toMatchObject({
        phase: 'confirming',
        waiting: [lastKey.author],
      });
      // A keyholder that states another key makes the DKG fail; no key is used.
      const dissent = {
        ...lastKey,
        id: 'dissent',
        body: { ...(lastKey.body as object), groupKey: '02'.padEnd(66, '1') },
      };
      const failed = KEYED.log.append(dissent);
      expect(keyPhase(failed, ELECTION, EID)).toMatchObject({ phase: 'failed' });
      expect(electionKey(failed, ELECTION, EID)).toBeNull();
    },
  );

  keeps(
    'F6',
    'a keyholder releases only after polls closed are witnessed, and an early release is never used',
    () => {
      const [k1, k2] = HOLDERS as [Keyholder, Keyholder];
      expect(() => k1.release(KEYED.log, 25)).toThrow(/not witnessed/);
      const closed = KEYED.log
        .append(stamp('t1', EID, 'polls_closed', 30))
        .append(stamp('t2', EID, 'polls_closed', 30));
      const r1 = k1.release(closed, 30);
      const r2 = k2.release(closed, 30);
      expect(releasedSecret(closed.append(r1).append(r2), ELECTION, EID)).not.toBeNull();
      // A release stamped before the witnessed close (one made early and back-dated) is ignored.
      const early = { ...r2, id: 'early', stamp: 29 };
      expect(releasedSecret(closed.append(r1).append(early), ELECTION, EID)).toBeNull();
    },
  );

  keeps('F8', 'any k released shares open the votes; fewer, or a forged share, do not', () => {
    const closed = KEYED.log
      .append(stamp('t1', EID, 'polls_closed', 30))
      .append(stamp('t2', EID, 'polls_closed', 30));
    const releases = HOLDERS.map((h) => h.release(closed, 30));
    const sealed = sealVote(GROUP, EID, 'chair', 'bimal');
    for (const pair of [
      [0, 1],
      [0, 2],
      [1, 2],
    ] as const) {
      const log = closed.appendAll(pair.map((i) => releases[i] as Rec));
      expect(openVote(releasedSecret(log, ELECTION, EID) as Uint8Array, sealed, EID, 'chair')).toBe(
        'bimal',
      );
    }
    expect(releasedSecret(closed.append(releases[0] as Rec), ELECTION, EID)).toBeNull();
    const r0 = releases[0] as Rec<{
      election: string;
      share: { identifier: string; signingShare: string };
    }>;
    const r1 = releases[1] as typeof r0;
    const forged = {
      ...r1,
      id: 'forged',
      body: { ...r1.body, share: { ...r1.body.share, signingShare: r0.body.share.signingShare } },
    };
    expect(releasedSecret(closed.append(r0).append(forged), ELECTION, EID)).toBeNull();
  });
});
