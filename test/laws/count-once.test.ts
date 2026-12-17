/**
 * Law F5 with the count done once (ADR-0010, amendment of 2026-12-17): the tally is the sum of the
 * decrypted votes whichever way a vote is opened, and however many reads count it.
 *
 * - A vote opens through OpenSSL's ECDH (`src/ecies.ts`) to exactly what `@cosys/crypto`'s
 *   `openWith` opens it to, on honest boxes, and refuses what `openWith` refuses: a flipped bit in
 *   the ciphertext, the nonce or the ephemeral key, another secret, another domain tag, a point off
 *   the curve, and hex that is not hex.
 * - A block's votes opened once and read again (`openVotes`) are what opening each again gives,
 *   and a different secret or another ballot is not served from what was opened before.
 * - The whole election counts the same on every read: an officer's tally, read three times, is one
 *   answer, and a voter's recount matches the officer's sealed root.
 */

import { openWith, sealTo, transportKeyPair } from '@cosys/crypto';
import { gen } from '@cosys/meta';
import { expect } from 'vitest';

import { openSealed } from '../../src/ecies';
import { result } from '../../src/election/count';
import { electionIn } from '../../src/election/election';
import { finalRoll } from '../../src/election/registration';
import { openVote, openVotes, sealVote } from '../../src/election/keys';
import { run } from '../../src/script/script';
import { widened } from '../../src/script/widen';
import { World } from '../../src/world';
import { forAll, keeps } from '../support/law';

const hex = (s: string): Uint8Array => Uint8Array.from(Buffer.from(s, 'hex'));
const flipHex = (s: string, at: number): string => {
  const b = Buffer.from(s, 'hex');
  b[at % b.length]! ^= 1;
  return b.toString('hex');
};
const same = (a: Uint8Array | null, b: Uint8Array | null): boolean =>
  a === null || b === null ? a === b : Buffer.from(a).equals(Buffer.from(b));

keeps('F5', 'a vote opens through OpenSSL to exactly what openWith opens it to', () => {
  const k = transportKeyPair();
  const other = transportKeyPair();
  const secret = hex(k.secret);
  const runs = forAll(
    'open agrees',
    (r): [number, number] => [gen.int(0, 200)(r), gen.int(0, 4096)(r)],
    ([len, at]) => {
      const msg = Uint8Array.from({ length: len }, (_, i) => (i * 13 + at) & 0xff);
      const box = sealTo(k.publicKey, msg, 'ballot');
      const honest = openSealed(secret, box, 'ballot');
      if (!same(honest, msg) || !same(honest, openWith(secret, box, 'ballot'))) return false;
      const cases: [Uint8Array, typeof box, string][] = [
        [secret, { ...box, ct: flipHex(box.ct, at) }, 'ballot'],
        [secret, { ...box, nonce: flipHex(box.nonce, at) }, 'ballot'],
        [secret, { ...box, epk: flipHex(box.epk, at) }, 'ballot'],
        [hex(other.secret), box, 'ballot'],
        [secret, box, 'share'],
        [secret, { ...box, epk: `02${'ff'.repeat(32)}` }, 'ballot'],
        [secret, { ...box, epk: box.epk.slice(2) }, 'ballot'],
        [secret, { ...box, ct: 'zz' }, 'ballot'],
        [new Uint8Array(31), box, 'ballot'],
      ];
      return cases.every(([s, b, info]) => same(openSealed(s, b, info), openWith(s, b, info)));
    },
    { seed: 20261217, runs: 200 },
  );
  expect(runs).toBe(200);
});

keeps('F5', 'a block opened once reads back as opening each vote again', () => {
  const k = transportKeyPair();
  const other = transportKeyPair();
  const secret = hex(k.secret);
  const votes = ['asha', 'bimal', 'asha'].map((c) => sealVote(k.publicKey, 'e', 'chair', c)).sort();
  const each = votes.map((v) => openVote(secret, v, 'e', 'chair'));
  expect([...each].sort()).toEqual(['asha', 'asha', 'bimal']);
  expect(openVotes(secret, votes, 'e', 'chair')).toEqual(each);
  // Read again: the same answer, whether opened before or not.
  expect(openVotes(secret, votes, 'e', 'chair')).toEqual(each);
  // Another secret, ballot or election is its own entry: nothing opens that should not.
  expect(openVotes(hex(other.secret), votes, 'e', 'chair')).toEqual([null, null, null]);
  expect(openVotes(secret, votes, 'e', 'treasurer')).toEqual([null, null, null]);
  expect(openVotes(secret, votes, 'f', 'chair')).toEqual([null, null, null]);
});

keeps(
  'F5',
  'an election counts the same on every read, and a voter’s recount meets the sealed root',
  async () => {
    const s = widened(40);
    const w = new World(s.parties);
    const out = await run(s, w);
    const log = await w.log('o1');
    const proposal = log.records().find((r) => r.concept.startsWith('election@'));
    const id = proposal!.id;
    const e = electionIn(log, id)!;
    const roll = finalRoll(log, e, id) ?? [];
    const reads = [0, 1, 2].map(() => result(log, e, id, roll));
    expect(reads[0]!.status).toBe('sealed');
    expect(reads[1]).toEqual(reads[0]);
    expect(reads[2]).toEqual(reads[0]);
    // v1 holds its own block, fetched the rest to recount, and reads the root the officers sealed.
    const v1 = out.filter((o) => o.as === 'v1' && o.verb === 'results').at(-1);
    expect(v1).toMatchObject({ answer: { status: 'sealed' } });
    if (reads[0]!.status === 'sealed')
      expect((v1 as unknown as { answer: { root: string } }).answer.root).toBe(reads[0]!.root);
  },
  120_000,
);
