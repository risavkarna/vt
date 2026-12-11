/**
 * The witness box (ADR-0003 as settled 2026-12-11): party stamps and RFC 3161 tokens behind one
 * interface, giving the same attestations. The RFC 3161 verifier here is a stand-in that reads a
 * fixed token shape: it tests the box's dispatch and refusals. The real verifier's tests, against
 * tokens `openssl ts` made, are `rfc3161.test.ts`.
 */

import { sealCounts } from '@cosys/meta';
import { describe, expect, it } from 'vitest';

import { WitnessBox, type AnyStamp, type Rfc3161Verifier } from '../../src/time/tsa';
import { tsaDouble } from '../support/personas';

const DIGEST = 'ab'.repeat(32);
const NOW = Date.UTC(2026, 11, 11, 6);
const enc = (s: string) => Buffer.from(s).toString('hex');

/** Accepts a token `ok:<digest>:<pin>:<at>` and nothing else. */
const standIn: Rfc3161Verifier = {
  verify(token, digest, pin) {
    const [tag, d, p, at] = Buffer.from(token).toString().split(':');
    return tag === 'ok' && d === digest && p === pin ? Number(at) : null;
  },
};

describe('the witness box', () => {
  const party = tsaDouble('tsa-party', 'prompt');
  const box = new WitnessBox(
    [
      { name: 'tsa-party', kind: 'party', key: party.key },
      { name: 'tsa-3161', kind: 'rfc3161', key: 'pin1' },
    ],
    standIn,
  );

  it('gives one attestation shape for a party stamp and an RFC 3161 token', async () => {
    const p = await party.stamp(DIGEST, NOW);
    if (!p) throw new Error('no stamp');
    const stamps: AnyStamp[] = [
      { kind: 'party', ...p },
      {
        kind: 'rfc3161',
        tsa: 'tsa-3161',
        digest: DIGEST,
        token: enc(`ok:${DIGEST}:pin1:${NOW + 5}`),
      },
    ];
    const got = box.attest(stamps, DIGEST);
    expect(got).toEqual([
      { by: 'tsa-party', at: NOW },
      { by: 'tsa-3161', at: NOW + 5 },
    ]);
    const rule = { kind: 'witness' as const, witnesses: ['tsa-party', 'tsa-3161'], need: 2 };
    expect(sealCounts(rule, got)).toMatchObject({ counts: true, at: NOW + 5 });
  });

  it('refuses an undeclared TSA, a kind other than declared, another digest and a bad token', async () => {
    const p = await party.stamp(DIGEST, NOW);
    if (!p) throw new Error('no stamp');
    expect(box.check({ kind: 'party', ...p, tsa: 'tsa-x' }, DIGEST)).toMatch(/not a declared TSA/);
    expect(
      box.check({ kind: 'rfc3161', tsa: 'tsa-party', digest: DIGEST, token: '00' }, DIGEST),
    ).toMatch(/declared party/);
    expect(box.check({ kind: 'party', ...p }, 'cd'.repeat(32))).toMatch(/another digest/);
    expect(box.check({ kind: 'party', ...p, at: p.at + 1 }, DIGEST)).toBe('bad stamp signature');
    const wrongPin = enc(`ok:${DIGEST}:pin2:${NOW}`);
    expect(
      box.check({ kind: 'rfc3161', tsa: 'tsa-3161', digest: DIGEST, token: wrongPin }, DIGEST),
    ).toBe('the time-stamp token does not verify');
  });

  it('without an RFC 3161 verifier, refuses every token rather than trusting it', () => {
    const bare = new WitnessBox([{ name: 'tsa-3161', kind: 'rfc3161', key: 'pin1' }]);
    const token = enc(`ok:${DIGEST}:pin1:${NOW}`);
    expect(bare.check({ kind: 'rfc3161', tsa: 'tsa-3161', digest: DIGEST, token }, DIGEST)).toBe(
      'no RFC 3161 verifier is configured',
    );
  });
});
