/**
 * What the members of a pool send each other (`src/verbs/send.ts` `agree`), read as each member
 * reads it: with its own pool key. Law F2: the election key is released to every voter for the
 * count, so a member that ever held another's sealed vote beside its name could open it by name.
 */

import { openWith, transportKeyPair } from '@cosys/crypto';
import { expect, test } from 'vitest';

import { POOL_MAX, POOL_MIN } from '../../src/election/count';
import {
  POOL_INFO,
  Rendezvous,
  formationHolds,
  formationOf,
  type Entry,
  type Formation,
  type Formed,
} from '../../src/election/pool';
import { agree } from '../../src/verbs/send';

type Ask = Parameters<typeof agree>[1];
type Request = { op: string; to?: string; poolKey?: string; envelope?: unknown };

const entryOf = (i: number): Entry => ({
  // Votes sort against their voters, so lists kept in step would not pass for sorted ones.
  vote: `sealed-${String(99 - i)}`,
  voter: `voter-${String(i).padStart(2, '0')}`,
  author: `device-${i}`,
});

async function pooled(size: number): Promise<{
  forms: (Formation | null)[];
  read: Map<string, string[]>;
  pool: Formed;
  keys: { publicKey: string; entry: Entry }[];
}> {
  const box = new Rendezvous(Date.now);
  const members = Array.from({ length: size }, (_, i) => ({
    ...transportKeyPair(),
    entry: entryOf(i),
  }));
  const secrets = new Map(members.map((m) => [m.publicKey, m.secret]));
  const pool: Formed = {
    id: 'p1',
    topic: 'e/b',
    members: members.map((m) => m.publicKey).sort(),
    at: 22,
  };
  const read = new Map<string, string[]>();
  const ask = (async (q: Request) => {
    if (q.op === 'put') {
      const to = q.to as string;
      const plain = openWith(secrets.get(to)!, q.envelope as never, POOL_INFO);
      read.set(to, [...(read.get(to) ?? []), new TextDecoder().decode(plain!)]);
      box.put(to, q.envelope);
      return { ok: true };
    }
    return { ok: true, envelopes: box.take(q.poolKey as string) };
  }) as unknown as Ask;
  const forms = await Promise.all(
    members.map((m) => agree(m.entry, ask, m, pool, Date.now() + 10_000)),
  );
  return { forms, read, pool, keys: members };
}

test.each([POOL_MIN, POOL_MAX])(
  'F2: in a pool of %i every member agrees on one block and only the former sees a pairing',
  async (size) => {
    const { forms, read, pool, keys } = await pooled(size);
    for (const f of forms) expect(f).toEqual(forms[0]);
    expect(forms[0]?.voters).toHaveLength(size);
    for (const { publicKey, entry } of keys) {
      if (publicKey === pool.members[0]) continue;
      const got = read.get(publicKey)!.map((t) => JSON.parse(t) as { form: Formation });
      expect(got).toHaveLength(1);
      const { form, ...rest } = got[0]!;
      expect(rest).toEqual({ kind: 'form', pool: 'p1' });
      expect(Object.keys(form).sort()).toEqual(['author', 'stamp', 'voters', 'votes']);
      expect(form.votes).toEqual([...form.votes].sort());
      expect(form.voters).toEqual([...form.voters].sort());
      expect(form.votes).toContain(entry.vote);
    }
  },
);

test('a member refuses a formation that is not its block, or that shows who cast which vote', () => {
  const entries = [0, 1, 2].map(entryOf);
  const good = formationOf(entries, 22);
  const mine = entries[0]!;
  expect(formationHolds(good, mine)).toBe(true);
  const bad: [string, unknown][] = [
    ['lists kept in step', { ...good, votes: entries.map((e) => e.vote) }],
    ['its vote left out', { ...good, votes: ['a', 'b', 'c'] }],
    ['its registrant left out', { ...good, voters: ['x', 'y', 'z'] }],
    ['a voter twice', { ...good, voters: [mine.voter, mine.voter, 'z'] }],
    ['more votes than voters', { ...good, votes: [...good.votes, 'z'] }],
    ['too few', formationOf(entries.slice(0, 2), 22)],
    ['the first voter under another author', { ...good, author: 'device-9' }],
    ['the pairs themselves', { entries, stamp: 22 }],
    ['nothing', undefined],
  ];
  for (const [why, f] of bad) expect(formationHolds(f as Formation, mine), why).toBe(false);
});
