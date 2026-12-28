/**
 * Laws F2, T9 and H2: the vote stays private until it is sealed into a block, and the pool keeps
 * nothing durable. F2 and T9 are checked over a whole election through the production path; H2 is a
 * fence on the pool module, whose only durable output is a block and its consents.
 */

import { readFileSync } from 'node:fs';

import { PenLog, draftLeak, type Rec } from '@cosys/meta';
import { expect } from 'vitest';

import { FINAL_VOTE, VOTE_BLOCK, VOTE_BLOCK_VOTER, key, sharedRegistry, voteDraft } from '../../src/concepts';
import { draftWindow } from '../../src/election/election';
import { Rendezvous, blockRecord } from '../../src/election/pool';
import { formed } from '../support/formed';
import { keeps } from '../support/law';
import { ELECTION, EID, castElection, wholeElection } from '../support/election';

keeps(
  'F2',
  'no durable record links a registrant to an option: a block keeps votes and voters apart',
  () => {
    const cast = castElection({ v1: 'asha', v2: 'bimal', v3: 'bimal' });
    expect(cast.pooled.refused).toEqual([]);
    const shared = wholeElection({ v1: 'asha', v2: 'bimal', v3: 'bimal' });

    // No block carries a choice in the clear, and each list is sorted so position links nothing.
    for (const b of cast.blocks) {
      expect(b.concept).toBe(key(VOTE_BLOCK));
      expect(b.body.votes).toEqual([...b.body.votes].sort());
      expect(b.body.voters).toEqual([...b.body.voters].sort());
      expect(b.body.votes.length).toBe(b.body.voters.length);
      expect(JSON.stringify(b.body)).not.toContain('asha');
      expect(JSON.stringify(b.body)).not.toContain('bimal');
    }

    // The same votes and voters in any pairing make the same block body: the record holds the
    // multiset of votes and the set of voters, never which voter cast which.
    const a = blockRecord(
      EID,
      'chair',
      formed(
        [
          { vote: 's1', voter: 'v1' },
          { vote: 's2', voter: 'v2' },
          { vote: 's3', voter: 'v3' },
        ],
        'v1',
        21,
      ),
    );
    const b = blockRecord(
      EID,
      'chair',
      formed(
        [
          { vote: 's3', voter: 'v1' },
          { vote: 's1', voter: 'v2' },
          { vote: 's2', voter: 'v3' },
        ],
        'v1',
        21,
      ),
    );
    expect(a.body).toEqual(b.body);
    expect(a.id).toBe(b.id);

    // No record of the shared log names a draft or a final vote.
    expect(
      shared
        .records()
        .filter(
          (r) =>
            r.concept === key(FINAL_VOTE) ||
            r.concept === key(voteDraft(draftWindow(ELECTION))),
        ),
    ).toEqual([]);
    expect(draftLeak(shared, key(voteDraft(draftWindow(ELECTION))))).toBeNull();
  },
);

keeps(
  'T9',
  'only the final vote leaves a voter’s own log; drafts and strike-outs stay private',
  () => {
    const cast = castElection({ v1: 'asha', v2: 'bimal', v3: 'bimal' });
    const shared = wholeElection({ v1: 'asha', v2: 'bimal', v3: 'bimal' });
    const draftConcept = voteDraft(draftWindow(ELECTION));
    const held = new Set(shared.records().map((r) => r.id));

    for (const d of cast.devices) {
      const drafts = d.drafts();
      expect(drafts.length).toBeGreaterThan(0);
      for (const r of drafts) {
        expect(r.concept).toBe(key(draftConcept));
        expect(held.has(r.id)).toBe(false);
        expect(JSON.stringify(shared.records())).not.toContain(r.id);
      }
    }
    // A final vote is the only vote record that leaves: it is not in the shared log either; the
    // block carries only its sealed text.
    for (const f of cast.finals) {
      expect(f.concept).toBe(key(FINAL_VOTE));
      expect(held.has(f.id)).toBe(false);
      expect(shared.records().some((r) => r.body === f.body)).toBe(false);
    }
    const reg = sharedRegistry();
    const d = cast.devices[0] as (typeof cast.devices)[number];
    expect(reg.refusal(d.drafts()[0] as Rec)).toMatch(/undeclared concept/);
    expect(reg.refusal(cast.finals[0] as Rec)).toMatch(/undeclared concept/);
    expect(() => d.syncWith(cast.devices[1] as (typeof cast.devices)[number])).toThrow(
      /own devices/,
    );
  },
);

keeps(
  'H2',
  'the pool keeps no durable message: its rendezvous is memory only, and only blocks and consents are records',
  () => {
    const r = new Rendezvous(() => 0);
    r.put('pool-1', { to: 'pool-1', envelope: 'sealed' });
    expect(r.take('pool-1')).toEqual([{ to: 'pool-1', envelope: 'sealed' }]);
    expect(r.take('pool-1')).toEqual([]);
    r.put('pool-2', { to: 'pool-2' });
    r.leave('pool-2');
    expect(r.take('pool-2')).toEqual([]);

    // A pool's durable output is a block and its members' consents, and nothing else. The module
    // imports no storage box and appends to no log: the one way it writes is `record`.
    const source = readFileSync(new URL('../../src/election/pool.ts', import.meta.url), 'utf8');
    expect(source).not.toMatch(/StorageBox|from '\.\.\/boxes/);
    expect(source).not.toMatch(/\.append\(|\.arrive\(/);
    expect(source).not.toMatch(/POOL_(PRESENCE|MAILBOX|MESSAGE)/);

    const cast = castElection({ v1: 'asha', v2: 'bimal', v3: 'bimal' });
    for (const rec of cast.log.records()) {
      const concept = rec.concept;
      if (concept === key(VOTE_BLOCK) || concept === key(VOTE_BLOCK_VOTER)) continue;
      // Every other record is the election, its key ceremony, the roll or a witness stamp.
      expect(concept).not.toMatch(/pool|presence|mailbox/i);
    }
  },
);
