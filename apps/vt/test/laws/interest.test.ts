/**
 * Law C6 with interest sets (ADR-0010, amendment of 2026-12-17): once peers have handed each other
 * what they hold, every peer holds the shared records its interest names, each through its own door.
 *
 * On the widened whole election run through `World`:
 *
 * - An officer holds every shared record. Every other party holds exactly the officer's log
 *   filtered by its interest: a voter everything but other registrants' paperwork, a keyholder and
 *   a TSA everything but paperwork. Parties of one interest hold the same records.
 * - A voter's store does not grow with the electorate: from 8 voters to 32 it holds the same
 *   records, its own block among them and no other (voter blocks, the amendment's second part).
 * - Every record a party holds passed its door: nothing a party holds is quarantined, and nothing
 *   it was owed is missing.
 */

import { PenLog, gen, type Rec } from '@cosys/meta';
import { expect } from 'vitest';

import {
  ASSOCIATION,
  ASSOCIATION_REQUEST,
  DKG_BINDING,
  ELECTION_PROPOSAL,
  ELECTION_WITNESS,
  OFFICER,
  REGISTRANT,
  REGISTRATION_DECISION,
  REGISTRATION_REQUEST,
  VOTE_BLOCK,
  VOTE_BLOCK_VOTER,
  key,
} from '../../src/concepts';
import {
  Interests,
  ancestryOf,
  forMember,
  membersOf,
  ownerOf,
  wants,
  type Entitlement,
} from '../../src/interest';
import { record } from '../../src/records';
import { run } from '../../src/script/script';
import { widened } from '../../src/script/widen';
import { World } from '../../src/world';
import { forAll, keeps } from '../support/law';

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
  'a voter’s store does not grow with the electorate: its own block, no other voter’s records',
  async () => {
    const held: { all: number; blocks: number; officerBlocks: number }[] = [];
    for (const n of [8, 32]) {
      const w = await election(n);
      // v2 casts and sends and reads no results; v1 reads them, and fetches the blocks to recount.
      const rs = (await w.log('v2')).records();
      const blocks = rs.filter((r) => r.concept === key(VOTE_BLOCK));
      expect(blocks.every((b) => (b.body as { voters: string[] }).voters.includes('v2'))).toBe(
        true,
      );
      const recounted = (await w.log('v1')).records().filter((r) => r.concept === key(VOTE_BLOCK));
      expect(recounted.length).toBe(
        (await w.log('o1')).records().filter((r) => r.concept === key(VOTE_BLOCK)).length,
      );
      const officerBlocks = (await w.log('o1'))
        .records()
        .filter((r) => r.concept === key(VOTE_BLOCK)).length;
      held.push({ all: rs.length, blocks: blocks.length, officerBlocks });
    }
    const [small, large] = held as [(typeof held)[0], (typeof held)[0]];
    // Four times the voters: the officer holds more blocks, the voter its one and the same records.
    expect(large.officerBlocks).toBeGreaterThan(small.officerBlocks);
    expect(small.blocks).toBe(1);
    expect(large.blocks).toBe(1);
    expect(large.all).toBe(small.all);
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
  // vb is sent its own chain and the public records, not va's paperwork, and not a block it is
  // not in (voter blocks).
  expect(sent(base)).toEqual(ids([proposal, ...b]));
  // A consent va's device signed for registrant ra is ra's alone: vb is not sent it.
  const consent = rec(
    key(VOTE_BLOCK_VOTER),
    'device-of-va',
    [{ role: 'of', target: block.id }],
    { voter: 'ra' },
    3,
  );
  expect(sent([...base, consent])).toEqual(ids([proposal, ...b]));
  // A block va's device signed holding rb too: vb goes by rb, so it is sent the block and ra's
  // chain, the ancestor its door checks the device's signature against.
  const shared = rec(
    key(VOTE_BLOCK),
    'device-of-va',
    [],
    { voters: ['ra', 'rb'], votes: ['x', 'y'] },
    4,
  );
  expect(sent([...base, consent, shared])).toEqual(ids([proposal, ...a, ...b, shared]));
  // A keyholder (it wrote a key-ceremony record) and a TSA an officer declared are sent every
  // block, since they check and stamp them, and only the paperwork their doors check a device's
  // signature against: ra's, for the blocks and consent va's device signed; never vb's.
  const binding = rec(key(DKG_BINDING), 'kb', [], { election: 'e' }, 5);
  const declared = rec(key(ELECTION_WITNESS), 'o1', [{ role: 'of', target: proposal.id }], {
    election: 'e',
    tsa: 'tb',
  });
  const all = [...base, consent, shared, binding, declared];
  for (const worker of ['kb', 'tb'])
    expect(ids(forMember(worker, PenLog.of(all), all)), worker).toEqual(
      ids([proposal, ...a, block, consent, shared, binding, declared]),
    );
  // An officer member is sent everything.
  const officer = rec(key(OFFICER), 'o1', [], { user: 'vb' });
  expect(sent([...base, officer])).toEqual(ids([...base, officer]));
});

keeps(
  'C6',
  'handing what is new to the parties it touches hands each party exactly its interest',
  async () => {
    // A sender that has handed a party everything it was owed visits it next only when a new
    // record touches it (`Interests.touchedBy`), and hands it the records new since and those its
    // grown names and ancestry newly reach (`Interests.owedSince`): the replicator's pass. Taken in
    // any split of the officer's log into batches, what each party is handed adds up to exactly its
    // interest in the whole log, and never anything outside it.
    const w = await election(8);
    const log = (await w.log('o1')).records();
    const whole = membersOf(PenLog.of(log));
    const target = new Map(w.names().map((u) => [u, new Set(ids(whole(u, log)))]));
    const runs = forAll(
      'batches hand exactly the interest',
      (r) => Array.from({ length: 12 }, () => gen.int(1, 60)(r)),
      (cuts) => {
        const ix = new Interests();
        const was = new Map<string, Entitlement | null>(w.names().map((u) => [u, null]));
        const handed = new Map(w.names().map((u) => [u, new Set<string>()]));
        let at = 0;
        for (let c = 0; at < log.length; c++) {
          const batch = log.slice(at, at + (cuts[c % cuts.length] ?? 1));
          at += batch.length;
          ix.add(batch);
          // A push visits the users a batch touches and those always checked; no other user is
          // owed anything from it.
          const touched = ix.touchedBy(batch);
          const always = new Set(ix.wide());
          for (const u of w.names()) {
            const e = ix.entitlement(u);
            const prior = was.get(u) ?? null;
            const visited = touched === 'all' || touched.has(u) || always.has(u) || prior === null;
            if (!visited && ix.owedSince(e, prior, batch).length > 0) return false;
            if (!visited) continue;
            for (const r of ix.owedSince(e, prior, batch)) {
              if (!target.get(u)?.has(r.id)) return false;
              handed.get(u)?.add(r.id);
            }
            was.set(u, e);
          }
        }
        return w.names().every((u) => handed.get(u)?.size === target.get(u)?.size);
      },
      { seed: 20261217, runs: 40 },
    );
    expect(runs).toBe(40);
  },
);
