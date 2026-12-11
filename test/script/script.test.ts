import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { openSqliteStorage } from '../../src/boxes/sqlite';
import { key, sharedRegistry, VOTE_BLOCK } from '../../src/concepts';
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
    const reg = sharedRegistry();
    for (const p of script.parties) {
      const log = await w.log(p.name);
      expect(log.records().every((r) => reg.admits(r))).toBe(true);
      expect(log.records().some((r) => r.concept === key(VOTE_BLOCK))).toBe(true);
      expect(await w.party(p.name).store.quarantined()).toEqual([]);
    }
    expect(out.filter((o) => 'refused' in o)).toHaveLength(2);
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
    expect(sqlite).toEqual(memory);
  });
});
