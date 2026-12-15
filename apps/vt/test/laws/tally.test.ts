/**
 * Laws F5 and F9: the tally is the sum of the decrypted votes whatever order the blocks arrive in,
 * and each voter's own sealed entry (nonce included) is in its block exactly once and unaltered.
 */

import { PenLog } from '@cosys/meta';
import { expect } from 'vitest';

import { tally } from '../../src/election/count';
import { openVote } from '../../src/election/keys';
import { stamp } from '../../src/election/witness';
import { keeps } from '../support/law';
import { EID, ELECTION, HOLDERS, castElection, testSecret } from '../support/election';

const VOTERS = ['v1', 'v2', 'v3'] as const;
const CHOICES = { v1: 'asha', v2: 'bimal', v3: 'bimal' } as const;

/** The counts the sealed votes open to, block by block. */
function openedCounts(log: PenLog, secret: Uint8Array): Record<string, number> {
  const out: Record<string, number> = { asha: 0, bimal: 0 };
  for (const r of log.records()) {
    if (r.concept !== 'vote_block@1') continue;
    const b = r.body as { votes: readonly string[]; ballot: string };
    for (const sealed of b.votes) {
      const choice = openVote(secret, sealed, EID, b.ballot);
      if (choice !== null) out[choice] = (out[choice] ?? 0) + 1;
    }
  }
  return out;
}

keeps(
  'F5',
  'the tally equals the sum of decrypted votes whatever order the blocks arrive in',
  () => {
    const log = castElection(CHOICES).log;
    let closed = log
      .append(stamp('t2', EID, 'polls_closed', 30))
      .append(stamp('t3', EID, 'polls_closed', 30));
    for (const h of HOLDERS.slice(0, 2)) closed = closed.append(h.release(closed, 30));
    const secret = testSecret();
    const expected = openedCounts(closed, secret);
    expect(expected).toEqual({ asha: 1, bimal: 2 });
    const first = tally(closed, ELECTION, EID, VOTERS);
    expect(first?.counts.chair).toEqual(expected);
    expect(first?.disputed).toEqual([]);

    // Every order of the same records gives the same counts.
    const records = closed.records();
    for (let seed = 1; seed <= 24; seed++) {
      const shuffled = [...records];
      let x = seed;
      for (let i = shuffled.length - 1; i > 0; i--) {
        x = (x * 1103515245 + 12345) % 2 ** 31;
        const j = x % (i + 1);
        const at = shuffled[i] as (typeof shuffled)[number];
        shuffled[i] = shuffled[j] as (typeof shuffled)[number];
        shuffled[j] = at;
      }
      const permuted = PenLog.of<unknown>(shuffled);
      expect(tally(permuted, ELECTION, EID, VOTERS)?.counts.chair).toEqual(expected);
    }
  },
);

keeps(
  'F9',
  'each voter’s own sealed entry, nonce included, is in its block exactly once and unaltered',
  () => {
    const cast = castElection(CHOICES);
    const secret = testSecret();
    const byVoter = new Map(cast.finals.map((f) => [f.author, f.body.sealed]));
    const seen = new Map<string, number>();
    for (const b of cast.blocks)
      for (const sealed of b.body.votes) seen.set(sealed, (seen.get(sealed) ?? 0) + 1);

    for (const voter of VOTERS) {
      const sealed = byVoter.get(voter);
      expect(sealed, `${voter} has a final vote`).toBeDefined();
      expect(seen.get(sealed as string), `${voter}'s entry is in exactly one block`).toBe(1);
      expect(openVote(secret, sealed as string, EID, 'chair')).toBe(CHOICES[voter]);
      // The nonce is part of the sealed text: changing any byte makes it open to nothing.
      const text = sealed as string;
      const altered = `${text.slice(0, -1)}${text.endsWith('0') ? '1' : '0'}`;
      expect(openVote(secret, altered, EID, 'chair')).not.toBe(CHOICES[voter]);
    }
    for (const count of seen.values()) expect(count).toBe(1);
  },
);
