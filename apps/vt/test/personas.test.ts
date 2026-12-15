/**
 * The personas and TSA doubles behave as `docs/spec/laws.md` describes them (plan 0.5). These are
 * checks of the harness, not laws vt keeps: the witness laws (E4, H5, T6) close with the windows
 * that use them.
 */

import { forAll, gen, sealCounts, signRefusal, kernel } from '@cosys/meta';
import { describe, expect, test } from 'vitest';

import { attestations, collectStamps, stampValid } from '../src/time/tsa';
import {
  AGENT,
  ALL,
  KEYHOLDERS,
  OFFICERS,
  OFFICER_RULE,
  TSAS,
  VOTERS,
  signAs,
  signedBy,
  tsaDouble,
} from './support/personas';

const DIGEST = 'ab'.repeat(32);
const NOW = Date.UTC(2026, 11, 10, 12);
const witnessRule = (need: number, witnesses = TSAS.map((t) => t.name)) => ({
  kind: 'witness' as const,
  witnesses,
  need,
});

describe('personas', () => {
  test('three voters, three officers, three keyholders, one agent, two TSAs, every key distinct', () => {
    expect([VOTERS.length, OFFICERS.length, KEYHOLDERS.length, TSAS.length]).toEqual([3, 3, 3, 2]);
    expect(KEYHOLDERS.map((k) => k.behaviour)).toEqual(['prompt', 'slow', 'dissenting']);
    expect(TSAS.map((t) => t.persona.behaviour)).toEqual(['late', 'silent']);
    expect(new Set(ALL.map((p) => p.key)).size).toBe(ALL.length);
  });

  test('a signature verifies under its signer and no other persona', () => {
    forAll(
      'persona signatures',
      gen.tuple(gen.tuple(gen.pick(ALL), gen.pick(ALL)), gen.array(gen.int(0, 255), 16)),
      ([[a, b], bytes]) => {
        const m = Uint8Array.from(bytes);
        const sig = signAs(a, m);
        return signedBy(a, m, sig) && (a.key === b.key || !signedBy(b, m, sig));
      },
      { seed: 3, runs: 60 },
    );
  });

  test('officers seal at 2 of 3, never at 1', () => {
    const by = (n: number) => OFFICERS.slice(0, n).map((o) => ({ by: o.key }));
    expect(sealCounts(OFFICER_RULE, by(1)).counts).toBe(false);
    expect(sealCounts(OFFICER_RULE, by(2)).counts).toBe(true);
    expect(
      sealCounts(OFFICER_RULE, [{ by: OFFICERS[0].key }, { by: OFFICERS[0].key }]).counts,
    ).toBe(false);
  });

  test('the agent drafts, and a reserved operation is refused to it', () => {
    const vote = kernel.get('vote');
    if (!vote) throw new Error('kernel has no vote');
    expect(signRefusal(vote, { kind: 'agent', key: AGENT.key })).not.toBeNull();
    expect(signRefusal(vote, { kind: 'person', key: VOTERS[0].key })).toBeNull();
  });
});

describe('TSA doubles', () => {
  test('the late TSA stamps its own later time, the silent one never answers', async () => {
    const stamps = await collectStamps(TSAS, DIGEST, NOW, 20);
    expect(stamps.map((s) => [s.tsa, s.at])).toEqual([['tsa-late', NOW + 30_000]]);
  });

  test('a stamp verifies only for what it witnessed', async () => {
    const [s] = await collectStamps([tsaDouble('tsa-prompt', 'prompt')], DIGEST, NOW, 20);
    if (!s) throw new Error('no stamp');
    const key = tsaDouble('tsa-prompt', 'prompt').key;
    expect(stampValid(s, key)).toBe(true);
    expect(stampValid({ ...s, at: s.at - 1 }, key)).toBe(false);
    expect(stampValid({ ...s, digest: 'cd'.repeat(32) }, key)).toBe(false);
    expect(stampValid(s, TSAS[0].key)).toBe(false);
  });

  test('needing one stamp, the window closes at the late time; needing two, it stays open', async () => {
    const got = attestations(await collectStamps(TSAS, DIGEST, NOW, 20));
    expect(sealCounts(witnessRule(1), got)).toEqual({ counts: true, at: NOW + 30_000 });
    expect(sealCounts(witnessRule(2), got).counts).toBe(false);
  });

  test("an undeclared TSA's stamp does not count", async () => {
    const got = attestations(
      await collectStamps([tsaDouble('tsa-other', 'prompt')], DIGEST, NOW, 20),
    );
    expect(sealCounts(witnessRule(1), got).counts).toBe(false);
  });
});
