/**
 * Law B5: for every pool message m, m is in no durable log after its pool ends.
 *
 * Run end to end: the whole-election scenario through the verbs, every final vote handed to the
 * pool collected as the steps run, and after the run no party's store, log or quarantine holds one,
 * no pool is left in memory, and every vote reached the record only inside a block. The final vote
 * is in no registry, so a door would refuse it as an unknown concept even if one were sent.
 */

import { readFileSync } from 'node:fs';

import type { Rec } from '@cosys/meta';
import { expect } from 'vitest';

import {
  FINAL_VOTE,
  VOTE_BLOCK,
  authorityRegistry,
  key,
  sharedRegistry,
  voterRegistry,
} from '../../src/concepts';
import type { BlockBody } from '../../src/election/count';
import type { FinalBody } from '../../src/election/vote';
import { run, type Script } from '../../src/script/script';
import { World } from '../../src/world';
import { keeps } from '../support/law';

const script = JSON.parse(
  readFileSync(new URL('../../scenarios/full-election.json', import.meta.url), 'utf8'),
) as Script;

keeps(
  'B5',
  'every final vote that waits in a pool is in no store, log or quarantine once its pool ends',
  async () => {
    const w = new World(script.parties);
    const pooled = new Map<string, Rec<FinalBody>>();
    await run(script, w, {
      onStep: () => {
        for (const q of w.pool.values()) for (const f of q) pooled.set(f.id, f);
      },
    });
    expect(pooled.size, 'the scenario hands final votes to a pool').toBeGreaterThan(0);
    expect([...w.pool.keys()], 'no pool is left once its blocks are formed').toEqual([]);

    const sealedInBlocks = new Set<string>();
    for (const name of w.names()) {
      const p = w.party(name);
      const stored = await p.store.log();
      const aside = (await p.store.quarantined()).map((q) => q.record);
      const held = (await w.log(name)).records();
      for (const r of [...stored, ...aside, ...held]) {
        expect(pooled.has(r.id), `${name} holds pool message ${r.id}`).toBe(false);
        expect(r.concept, `${name} holds a final vote`).not.toBe(key(FINAL_VOTE));
        if (r.concept === key(VOTE_BLOCK))
          for (const v of (r.body as BlockBody).votes) sealedInBlocks.add(v);
      }
    }
    // What the pool carried reached the record only as a block's sealed vote.
    for (const f of pooled.values()) expect(sealedInBlocks.has(f.body.sealed)).toBe(true);
  },
  120_000,
);

keeps('B5', 'no registry admits the final vote, so no door can write one to a store', () => {
  const registries = [
    sharedRegistry(),
    authorityRegistry(),
    voterRegistry({ witnessesNeeded: 1, witnesses: ['t1'] }),
  ];
  const f = {
    id: 'f',
    concept: key(FINAL_VOTE),
    author: 'va',
    stamp: 21,
    entity: 'e/chair',
    refs: [],
    body: {},
  };
  for (const reg of registries) expect(reg.refusal(f)).not.toBeNull();
});
