import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { openSqliteStorage } from '../../src/boxes/sqlite';
import { key, sharedRegistry, USER, VOTE_BLOCK } from '../../src/concepts';
import { record } from '../../src/records';
import { run, type Outcome, type Script } from '../../src/script/script';
import { World } from '../../src/world';

const script = JSON.parse(
  readFileSync(new URL('../../scenarios/full-election.json', import.meta.url), 'utf8'),
) as Script;

const answer = (o: Outcome[], verb: string, as: string, n = 0) =>
  o.filter((x) => x.verb === verb && x.as === as)[n];

describe('scenarios/full-election.json', () => {
  it('runs a whole election through the verbs', async () => {
    const w = new World(script.parties);
    const out = await run(script, w);

    // Approval needs the officer quorum (2 of 3).
    expect(answer(out, 'approve', 'o1')).toMatchObject({ answer: { status: 'p' } });
    expect(answer(out, 'approve', 'o2')).toMatchObject({ answer: { status: 'a' } });
    expect(answer(out, 'refuse', 'o2')).toMatchObject({ answer: { status: 'r' } });
    expect(answer(out, 'roll-final', 'o2')).toMatchObject({ answer: { roll: ['va', 'vb', 'vc'] } });

    // Time-based votes: no sending before the period, no drafting after the witnessed close.
    expect(answer(out, 'send', 'va')).toMatchObject({ refused: 'outside the casting period' });
    expect(answer(out, 'cast', 'va', 2)).toMatchObject({
      refused: expect.stringMatching(/closed/),
    });
    expect(answer(out, 'receipt', 'va')).toMatchObject({ answer: { found: true } });

    // The last draft counts: va drafted asha, then bimal.
    expect(answer(out, 'tally', 'o1')).toMatchObject({ answer: { status: 'open' } });
    expect(answer(out, 'tally', 'o1', 1)).toMatchObject({
      answer: { counts: { chair: { asha: 1, bimal: 2 } }, disputed: [] },
    });
    expect(answer(out, 'results', 'vb')).toMatchObject({ answer: { status: 'pending' } });
    expect(answer(out, 'results', 'vb', 1)).toMatchObject({ answer: { status: 'sealed' } });

    // Law T9 across every store: only shared concepts, vote blocks present, no draft or final vote.
    // A voter holds only its own block (interest sets, voter blocks), and one that read `results`
    // fetched the rest to recount; one that never voted holds none.
    const reg = sharedRegistry();
    for (const p of script.parties) {
      const log = await w.log(p.name);
      expect(log.records().every((r) => reg.admits(r))).toBe(true);
      const blocks = log.records().filter((r) => r.concept === key(VOTE_BLOCK));
      if (p.role !== 'voter' || p.name === 'vb') expect(blocks.length).toBeGreaterThan(0);
      else if (p.name === 'vd') expect(blocks).toEqual([]);
      else
        expect(blocks.every((b) => (b.body as { voters: string[] }).voters.includes(p.name))).toBe(
          true,
        );
      expect(log.records()).toEqual(await w.party(p.name).store.log());
      expect(await w.party(p.name).store.quarantined()).toEqual([]);
    }
    // Key release waits for the witnessed polls-closed time (F6), then k = 2 releases open the votes.
    expect(answer(out, 'release', 'k3')).toMatchObject({
      refused: expect.stringMatching(/not witnessed/),
    });
    expect(answer(out, 'release', 'k2')).toMatchObject({ answer: { released: 2, need: 2 } });
    expect(answer(out, 'dkg-status', 'k3')).toMatchObject({ answer: { phase: 'ready' } });
    expect(answer(out, 'certifications', 'o3')).toMatchObject({
      answer: { certifications: [{ status: 'waiting', outcome: 'positive', signed: ['o1'] }] },
    });
    expect(answer(out, 'certifications', 'o3', 1)).toMatchObject({
      answer: {
        certifications: [{ status: 'certified', outcome: 'positive', signed: ['o1', 'o2'] }],
      },
    });
    expect(out.filter((o) => 'refused' in o)).toHaveLength(3);
  });
});

describe('the stores do not change what the verbs answer (K1, ADR-0010 §4)', () => {
  it('the scenario answers the same over SQLite boxes as over in-process ones', async () => {
    const memory = await run(script);
    const opened: { close(): void }[] = [];
    const sqlite = await run(
      script,
      new World(script.parties, (_party, clock) => {
        const db = openSqliteStorage(':memory:', clock);
        opened.push(db);
        return db.box;
      }),
    );
    for (const db of opened) db.close();
    // The DKG and the vote seals draw fresh randomness each run, so the group key and the hash of
    // the sealed blocks differ, and so does the sealed root, which names the blocks that count
    // (ADR-0004, amendment of 2026-12-28); ADR-0009 compares random values up to their first showing, and here
    // each shows once.
    const keyless = (o: unknown) =>
      JSON.stringify(o)
        .replace(/"groupKey":"[0-9a-f]+"/g, '"groupKey":"#1"')
        .replace(/"setHash":"[0-9a-f]+"/g, '"setHash":"#2"')
        .replace(/"(root|tallyRoot)":"[0-9a-f]+"/g, '"$1":"#3"');
    expect(keyless(sqlite)).toBe(keyless(memory));
  });
});

describe('World log snapshots', () => {
  it('a caller keeps the log it read as the world goes on writing', async () => {
    const w = new World(script.parties);
    const first = await w.log('o1');
    expect(first.size).toBe(0);
    expect(await w.log('o1')).toBe(first);
    await w.publish(
      'o1',
      record({
        concept: key(USER),
        author: 'o1',
        stamp: 1,
        entity: 'network/test/user/o1',
        body: { id: 'o1', name: 'Ana', network: 'test' },
      }),
    );
    expect(first.size).toBe(0);
    const next = await w.log('o1');
    expect(next).not.toBe(first);
    expect(next.size).toBe(1);
    expect(next.records()[0]!.concept).toBe(key(USER));
    expect(await w.log('o1')).toBe(next);
  });
});
