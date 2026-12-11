/**
 * The RFC 3161 verifier (ADR-0003, settled 2026-12-11) against tokens `openssl ts` made: the fixtures
 * in `rfc3161/`, made by `rfc3161/make.sh`, and fresh ones from the same script when `openssl` is on
 * the path. openssl's own `ts -verify` passed on each before vt read it.
 */

import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { gen } from '@cosys/meta';
import { describe, expect, it } from 'vitest';

import { rfc3161, rfc3161Refusal } from '../../src/time/rfc3161';
import { WitnessBox } from '../../src/time/tsa';
import { forAllAsync, keeps } from '../support/law';

const DIR = join(import.meta.dirname, 'rfc3161');
/** The digest the fixtures witness: SHA-256 of `vt`. */
const DIGEST = createHash('sha256').update('vt').digest('hex');
/** Their genTime, as `openssl ts -reply -text` prints it: Dec 11 12:23:24 2026 GMT. */
const AT = Date.UTC(2026, 11, 11, 12, 23, 24);

const file = (dir: string, name: string): Uint8Array =>
  new Uint8Array(readFileSync(join(dir, name)));
const pin = (dir: string, kind: string): string =>
  createHash('sha256')
    .update(file(dir, `${kind}.cert.der`))
    .digest('hex');

function hasOpenssl(): boolean {
  try {
    execFileSync('openssl', ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

describe('the RFC 3161 verifier', () => {
  for (const kind of ['rsa', 'ec'] as const) {
    it(`gives genTime for an ${kind} token and for the whole response`, () => {
      expect(rfc3161.verify(file(DIR, `${kind}.tst`), DIGEST, pin(DIR, kind))).toBe(AT);
      expect(rfc3161.verify(file(DIR, `${kind}.tsr`), DIGEST, pin(DIR, kind))).toBe(AT);
    });

    keeps('H8', `an ${kind} token for another digest or another pin is refused`, () => {
      const tok = file(DIR, `${kind}.tst`);
      expect(rfc3161Refusal(tok, 'ab'.repeat(32), pin(DIR, kind))).toBe('imprint differs');
      const other = kind === 'rsa' ? 'ec' : 'rsa';
      expect(rfc3161Refusal(tok, DIGEST, pin(DIR, other))).toBe(
        'the pinned certificate is not in the token',
      );
      expect(rfc3161.verify(tok.subarray(0, tok.length - 1), DIGEST, pin(DIR, kind))).toBeNull();
      expect(rfc3161.verify(new Uint8Array(), DIGEST, pin(DIR, kind))).toBeNull();
    });

    keeps('H8', `changing any byte of an ${kind} token refuses it or keeps its time`, async () => {
      const tok = file(DIR, `${kind}.tst`);
      const p = pin(DIR, kind);
      let refused = 0;
      await forAllAsync(
        `byte flips in ${kind}`,
        (r) => [gen.int(0, tok.length - 1)(r), gen.int(1, 255)(r)] as const,
        async ([at, x]) => {
          const bad = Uint8Array.from(tok);
          bad[at] = (bad[at] as number) ^ x;
          const t = rfc3161.verify(bad, DIGEST, p);
          if (t === null) refused++;
          return t === null || t === AT;
        },
        { seed: 3161, runs: 400 },
      );
      expect(refused).toBeGreaterThan(300);
    });
  }

  it('the witness box takes an RFC 3161 token through the verifier', () => {
    const box = new WitnessBox([{ name: 'tsa-x', kind: 'rfc3161', key: pin(DIR, 'ec') }], rfc3161);
    const token = Buffer.from(file(DIR, 'ec.tst')).toString('hex');
    expect(box.check({ kind: 'rfc3161', tsa: 'tsa-x', digest: DIGEST, token }, DIGEST)).toEqual({
      by: 'tsa-x',
      at: AT,
    });
    const rsa = Buffer.from(file(DIR, 'rsa.tst')).toString('hex');
    expect(box.check({ kind: 'rfc3161', tsa: 'tsa-x', digest: DIGEST, token: rsa }, DIGEST)).toBe(
      'the time-stamp token does not verify',
    );
  });

  it.skipIf(!hasOpenssl())('verifies fresh tokens openssl makes now, for a random digest', () => {
    const dir = mkdtempSync(join(tmpdir(), 'vt-tsa-'));
    try {
      const digest = randomBytes(32).toString('hex');
      const before = Date.now() - 2000;
      execFileSync('sh', [join(DIR, 'make.sh'), dir, digest], { stdio: 'ignore' });
      for (const kind of ['rsa', 'ec']) {
        const t = rfc3161.verify(file(dir, `${kind}.tst`), digest, pin(dir, kind));
        expect(t).not.toBeNull();
        expect(t as number).toBeGreaterThanOrEqual(before - 1000);
        expect(t as number).toBeLessThanOrEqual(Date.now() + 1000);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
