/**
 * Law C6 with interest sets (ADR-0010, amendment of 2026-12-17): once peers have handed each other
 * what they hold, every peer holds the shared records its interest names, each through its own door.
 *
 * On the widened whole election run through `World`:
 *
 * - An officer holds every shared record. Every other party holds exactly the officer's log
 *   filtered by its interest: a voter everything but other registrants' paperwork, a keyholder and
 *   a TSA everything but paperwork. Parties of one interest hold the same records.
 * - A voter's store grows only by the public outcome: from 8 voters to 32 it gains the extra vote
 *   blocks (sixteen votes to a block at most) and nothing else.
 * - Every record a party holds passed its door: nothing a party holds is quarantined, and nothing
 *   it was owed is missing.
 */

import { PenLog, type Rec } from '@cosys/meta';
import { expect } from 'vitest';

import {
  ASSOCIATION,
  ASSOCIATION_REQUEST,
  ELECTION_PROPOSAL,
  OFFICER,
  REGISTRANT,
  REGISTRATION_DECISION,
  REGISTRATION_REQUEST,
  VOTE_BLOCK,
  VOTE_BLOCK_VOTER,
  key,
} from '../../src/concepts';
import { ancestryOf, forMember, ownerOf, wants } from '../../src/interest';
import { record } from '../../src/records';
import { run } from '../../src/script/script';
import { widened } from '../../src/script/widen';
import { World } from '../../src/world';
import { keeps } from '../support/law';

async function election(n: number): Promise<World> {
  const s = widened(n);
  const w = new World(s.parties);
  await run(s, w);
  return w;
}

const ids = (rs: readonly Rec[]): string[] => rs.map((r) => r.id).sort();

keeps(
  'C6',
  'each party holds the officer’s log filtered by its interest, through its door',
  async () => {
    const w = await election(8);
    const full = await w.log('o1');
    const ancestry = ancestryOf(full);
    for (const o of w.names('officer'))
      expect(ids((await w.log(o)).records())).toEqual(ids(full.records()));
    let paperworkLeftOut = 0;
    for (const name of w.names()) {
      const p = w.party(name);
      const owed = full.records().filter((r) => wants(p, r, full, ancestry));
      paperworkLeftOut += full.records().length - owed.length;
      expect(ids((await w.log(name)).records()), name).toEqual(ids(owed));
      expect(await p.store.quarantined(), name).toEqual([]);
      // No voter holds another voter's paperwork; keyholders and TSAs hold none.
      for (const r of (await w.log(name)).records()) {
        const owner = ownerOf(r, full);
        if (owner === null) continue;
        expect(p.role, `${name} holds ${r.concept}`).toBe(
          p.role === 'officer' ? 'officer' : 'voter',
        );
        if (p.role === 'voter') expect(owner).toContain(name);
      }
    }
    expect(paperworkLeftOut).toBeGreaterThan(0);
  },
  120_000,
);

keeps(
  'C6',
  'a voter’s store grows only by the public outcome, not by other voters’ paperwork',
  async () => {
    const held: { all: number; blocks: number }[] = [];
    for (const n of [8, 32]) {
      const w = await election(n);
      const rs = (await w.log('v1')).records();
      held.push({ all: rs.length, blocks: rs.filter((r) => r.concept === key(VOTE_BLOCK)).length });
    }
    const [small, large] = held as [(typeof held)[0], (typeof held)[0]];
    // Four times the voters: one more block of at most sixteen votes, and nothing else.
    expect(large.blocks).toBeGreaterThan(small.blocks);
    expect(large.all - small.all).toBe(large.blocks - small.blocks);
  },
  120_000,
);

keeps('C6', 'a member is sent another registrant’s chain only when a device signed for it', () => {
  const rec = (concept: string, author: string, refs: Rec['refs'], body: unknown, stamp = 1): Rec =>
    record({ concept, author, stamp, entity: `${concept}/${author}/${stamp}`, refs, body });
  const proposal = rec(key(ELECTION_PROPOSAL), 'o1', [], { election: 'e' });
  const chain = (voter: string, registrant: string): Rec[] => {
    const req = rec(key(REGISTRATION_REQUEST), voter, [{ role: 'of', target: proposal.id }], {
      registrant,
    });
    const dec = rec(key(REGISTRATION_DECISION), 'o1', [{ role: 'decides', target: req.id }], {
      outcome: 'a',
    });
    const reg = rec(key(REGISTRANT), 'o1', [{ role: 'enacts', target: dec.id }], { registrant });
    const ask = rec(key(ASSOCIATION_REQUEST), voter, [{ role: 'of', target: req.id }], {
      registrant,
    });
    const assoc = rec(key(ASSOCIATION), 'o1', [{ role: 'of', target: ask.id }], { registrant });
    return [req, dec, reg, ask, assoc];
  };
  const a = chain('va', 'ra');
  const b = chain('vb', 'rb');
  // Signed by its first voter's own key, as in the world: no device, so no ancestor.
  const block = rec(key(VOTE_BLOCK), 'ra', [], { voters: ['ra'], votes: ['x'] }, 2);
  const base = [proposal, ...a, ...b, block];
  const sent = (records: readonly Rec[]) => ids(forMember('vb', PenLog.of(records), records));
  // vb is sent its own chain and the public records, and not va's paperwork.
  expect(sent(base)).toEqual(ids([proposal, ...b, block]));
  // A consent va's device signed for registrant ra: ra's chain is its ancestor, so it is sent.
  const consent = rec(
    key(VOTE_BLOCK_VOTER),
    'device-of-va',
    [{ role: 'of', target: block.id }],
    { voter: 'ra' },
    3,
  );
  expect(sent([...base, consent])).toEqual(ids([proposal, ...a, ...b, block, consent]));
  // An officer member is sent everything.
  const officer = rec(key(OFFICER), 'o1', [], { user: 'vb' });
  expect(sent([...base, officer])).toEqual(ids([...base, officer]));
});
