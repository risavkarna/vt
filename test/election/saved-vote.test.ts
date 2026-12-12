/**
 * The voter's saved vote (`src/election/saved-vote.ts`), seeded property tests for the laws `cast`
 * keeps: E3 (each version is a file made once; a later revision adds one, nothing is overwritten),
 * H6 (the vote is signed by the device key) and H7 (the marker, which any call reads without the
 * token, carries no choice, nonce or signature, and the sealed box opens only with the token).
 */

import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  bytesToHex,
  hexToBytes,
  randomBytes,
  signingPublicKey,
  verifySignature,
} from '@cosys/crypto';
import fc from 'fast-check';
import { expect, test } from 'vitest';

import {
  VoteExists,
  loadVote,
  projection,
  revealVote,
  saveVote,
  signVote,
  voteNonce,
  voterDigest,
  type VoteRecord,
} from '../../src/election/saved-vote';
import { TokenRefused, Vault } from '../../src/vault';

function peer(): { dir: string; vault: Vault; token: string; pub: string; secret: Uint8Array } {
  const dir = mkdtempSync(join(tmpdir(), 'vt-saved-vote-'));
  const token = join(dir, 'token');
  writeFileSync(token, bytesToHex(randomBytes(32)), { mode: 0o600 });
  const vault = new Vault(dir);
  const { secret } = vault.key(token);
  return { dir, vault, token, pub: bytesToHex(signingPublicKey(secret)), secret };
}

const choices = fc.array(
  fc.record({
    ballotId: fc.stringMatching(/^ballot-[a-z0-9]{1,8}$/),
    answers: fc.array(
      fc.record({
        questionCode: fc.stringMatching(/^[a-z]{1,6}$/),
        optionCodes: fc.array(fc.stringMatching(/^[a-z]{1,4}$/), { maxLength: 2 }),
      }),
      { minLength: 1, maxLength: 3 },
    ),
  }),
  { minLength: 1, maxLength: 3 },
);

const recordOf = (
  p: ReturnType<typeof peer>,
  revision: number,
  votes: readonly {
    ballotId: string;
    answers: { questionCode: string; optionCodes: string[] }[];
  }[],
): VoteRecord =>
  signVote(
    {
      v: 1,
      electionId: 'election-1797000000000',
      electionRevision: revision,
      savedAt: new Date(1_797_000_000_000 + revision).toISOString(),
      votes: votes.map((x) => ({ ...x, nonce: voteNonce() })),
      voter: { registrantId: 'r-1', deviceKey: p.pub },
    },
    p.secret,
  );

test('[E3, H6, H7] a saved vote opens only with the token, is signed by the device key, and its marker holds no choice', () => {
  fc.assert(
    fc.property(choices, (votes) => {
      const p = peer();
      const r = recordOf(p, 0, votes);
      const marker = saveVote(p.dir, p.vault, p.token, r);
      expect(
        verifySignature(hexToBytes(r.voter.signature), voterDigest(r), hexToBytes(p.pub)),
      ).toBe(true);

      const loaded = loadVote(p.dir, r.electionId, 0);
      expect(loaded.kind).toBe('saved');
      if (loaded.kind !== 'saved') return;
      expect(loaded.marker).toEqual(marker);
      expect(revealVote(p.vault, p.token, r.electionId, loaded.box)).toEqual(r);
      expect(JSON.parse(projection(r))).toEqual(votes);

      // Read without the token, the file shows no nonce, signature or choice.
      const file = readdirSync(join(p.dir, 'votes', r.electionId))
        .map((n) => readFileSync(join(p.dir, 'votes', r.electionId, n), 'utf8'))
        .join('');
      for (const v of r.votes) expect(file).not.toContain(v.nonce);
      expect(file).not.toContain(r.voter.signature);
      expect(file).not.toContain('optionCodes');

      const other = join(p.dir, 'other-token');
      writeFileSync(other, bytesToHex(randomBytes(32)), { mode: 0o600 });
      expect(() => revealVote(p.vault, other, r.electionId, loaded.box)).toThrow(TokenRefused);
      const broken = Uint8Array.from(loaded.box);
      broken[broken.length - 1]! ^= 1;
      expect(() => revealVote(p.vault, p.token, r.electionId, broken)).toThrow(TokenRefused);
    }),
    { numRuns: 20, seed: 52 },
  );
});

test('[E3] a version is made once; a later revision adds one beside it and the earlier stays', () => {
  fc.assert(
    fc.property(choices, choices, (first, second) => {
      const p = peer();
      const r0 = recordOf(p, 0, first);
      saveVote(p.dir, p.vault, p.token, r0);
      const before = readFileSync(join(p.dir, 'votes', r0.electionId, 'r0.json'), 'utf8');
      expect(() => saveVote(p.dir, p.vault, p.token, recordOf(p, 0, second))).toThrow(VoteExists);
      expect(loadVote(p.dir, r0.electionId, 1).kind).toBe('stale');

      const r1 = recordOf(p, 1, second);
      saveVote(p.dir, p.vault, p.token, r1);
      expect(readFileSync(join(p.dir, 'votes', r0.electionId, 'r0.json'), 'utf8')).toBe(before);
      const now = loadVote(p.dir, r0.electionId, 1);
      expect(now.kind).toBe('saved');
      if (now.kind === 'saved')
        expect(revealVote(p.vault, p.token, r1.electionId, now.box)).toEqual(r1);
    }),
    { numRuns: 15, seed: 53 },
  );
});

test('no saved vote reads as none, without the token', () => {
  const p = peer();
  expect(loadVote(p.dir, 'election-1', null)).toEqual({ kind: 'none' });
});
