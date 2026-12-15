import { describe, expect, it } from 'vitest';

import { CLAIM_SIGNERS } from './claims';
import {
  ALGEBRA_RULES,
  DERIVED_KINDS,
  DERIVED_PAYLOAD_SCHEMAS,
  MIN_COUNT,
  SINK_PURPOSES,
  sketchShows,
  type InputManifest,
} from './derived';
import './derived-kinds';
import { isKind, relayOf, travelsUnderGrant } from './kinds';
import { assertionSchema } from './schema/assert';

/** The `derived:` class and the `sink_for` claim (ADR-27 §3, §4; PLAN M28-1). */
const manifest: InputManifest = {
  selection: 'glucose rows of the pilot cohort',
  from: '2026-11-01T00:00:00+05:45',
  until: '2026-11-08T00:00:00+05:45',
  consent: 'ring_1',
  inputs: 120,
  root: 'a'.repeat(64),
  algebra: 'group',
};
const subject = [{ role: 'subject', to: 'b'.repeat(64), kind: 'key' }];

describe('the derived class (PLAN M28-1)', () => {
  it('registers four kinds, none under a grant, each by its own route or none', () => {
    for (const kind of DERIVED_KINDS) {
      expect(isKind(kind), kind).toBe(true);
      expect(travelsUnderGrant(kind), kind).toBe(false);
    }
    expect(DERIVED_KINDS.map(relayOf)).toEqual([
      'scope_parties',
      undefined,
      'concerned_units',
      'run_parties',
    ]);
  });

  it('shows a count about people only from the minimum up, and withholds a smaller one', () => {
    const aggregate = (counts: Record<string, number | null>) =>
      DERIVED_PAYLOAD_SCHEMAS['derived:aggregate'].safeParse({
        refs: [],
        manifest,
        purpose: 'analytics',
        counts,
      }).success;
    expect(aggregate({ readings: MIN_COUNT, none: 0, withheld: null })).toBe(true);
    expect(aggregate({ readings: MIN_COUNT - 1 })).toBe(false);
  });

  it('keeps a model as its manifest and its weights’ digest, never the weights', () => {
    const model = DERIVED_PAYLOAD_SCHEMAS['derived:model'];
    expect(
      model.safeParse({ refs: [], manifest, name: 'meter reader', weights: 'c'.repeat(64) })
        .success,
    ).toBe(true);
    expect(
      model.safeParse({ refs: [], name: 'meter reader', weights: 'c'.repeat(64) }).success,
    ).toBe(false);
  });

  it('records a simulation with the four things that run it again', () => {
    const simulation = DERIVED_PAYLOAD_SCHEMAS['derived:simulation'].safeParse({
      refs: [],
      commit: 'abc1234',
      scenario: 'family-glucose-week',
      profile: 'assumed-hill-2g',
      seed: 2026,
      result: { delivered: 28, arrivedOnce: true },
    });
    expect(simulation.success).toBe(true);
  });
});

describe('the sink_for claim (PLAN M28-1)', () => {
  it('is signed by the operator, never by the sink itself', () => {
    expect(CLAIM_SIGNERS.sink_for).toEqual({ signer: 'operator', aboutItself: false });
  });

  it('names one purpose from the closed list, and no other claim carries one', () => {
    const at = '2026-11-11T10:00:00+05:45';
    for (const purpose of SINK_PURPOSES)
      expect(
        assertionSchema.safeParse({ claim: 'sink_for', refs: subject, validFrom: at, purpose })
          .success,
      ).toBe(true);
    expect(
      assertionSchema.safeParse({ claim: 'sink_for', refs: subject, validFrom: at }).success,
    ).toBe(false);
    expect(
      assertionSchema.safeParse({
        claim: 'sink_for',
        refs: subject,
        validFrom: at,
        purpose: 'marketing',
      }).success,
    ).toBe(false);
    expect(
      assertionSchema.safeParse({
        claim: 'paired_with',
        refs: subject,
        validFrom: at,
        purpose: 'security',
      }).success,
    ).toBe(false);
  });
});

describe('which algebra an aggregate is (PLAN M28-7)', () => {
  it('is declared before it is built, and its table says what erasure and duplicates do to it', () => {
    const aggregate = DERIVED_PAYLOAD_SCHEMAS['derived:aggregate'];
    const { algebra: _algebra, ...undeclared } = manifest;
    expect(
      aggregate.safeParse({ refs: [], manifest: undeclared, purpose: 'analytics', counts: {} })
        .success,
    ).toBe(false);
    expect(ALGEBRA_RULES.group).toEqual({
      erasure: 'subtract',
      acrossSegments: 'add',
      duplicates: 'dedup',
    });
    expect(ALGEBRA_RULES.semilattice.duplicates).toBe('safe');
    expect(ALGEBRA_RULES.none.acrossSegments).toBe('never');
  });

  it('shows a sketch’s count only when the lower end of its bound clears the minimum', () => {
    expect(sketchShows(MIN_COUNT)).toBe(true);
    expect(sketchShows(MIN_COUNT - 1)).toBe(false);
  });
});
