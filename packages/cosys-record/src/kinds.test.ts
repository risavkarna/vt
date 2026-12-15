import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  registerKindSchemas,
  scoringFields,
  withSchemas,
  isControlKind,
  isKind,
  modalityOf,
  registeredKinds,
  registerKinds,
  SUBSTRATE,
  SUBSTRATE_KINDS,
  travelsUnderGrant,
} from './kinds';

/** The kind registry (the handoff's WP2): who owns each kind, and whether a grant may carry it. */

describe('the kind registry', () => {
  it('starts with the substrate’s own kinds, and only the tombstone travels', () => {
    const own = registeredKinds().filter((entry) => entry.modality === SUBSTRATE);
    expect(own.map((entry) => entry.kind).sort()).toEqual(Object.keys(SUBSTRATE_KINDS).sort());
    expect(own.filter((entry) => entry.travels).map((entry) => entry.kind)).toEqual(['tombstone']);
    for (const kind of ['grant', 'revoke', 'erasure_request', 'erasure_receipt', 'assert']) {
      expect(isControlKind(kind)).toBe(true);
      expect(travelsUnderGrant(kind)).toBe(false);
    }
    expect(isControlKind('tombstone')).toBe(false);
  });

  it('takes a modality’s kinds with its answers, and the same again from the same modality', () => {
    const kinds = { 'test_a:post': { travels: true }, test_a_note: { travels: false } };
    registerKinds('test-a', kinds);
    registerKinds('test-a', kinds);
    expect(isKind('test_a:post')).toBe(true);
    expect(modalityOf('test_a:post')).toBe('test-a');
    expect(travelsUnderGrant('test_a:post')).toBe(true);
    expect(travelsUnderGrant('test_a_note')).toBe(false);
    expect(isControlKind('test_a_note')).toBe(false);
  });

  it('refuses a kind another modality owns, the substrate’s included', () => {
    registerKinds('test-b', { test_b_row: { travels: false } });
    expect(() => registerKinds('test-c', { test_b_row: { travels: false } })).toThrow(/test-b/);
    expect(() => registerKinds('test-c', { grant: { travels: false, control: true } })).toThrow(
      /substrate/,
    );
    expect(() => registerKinds(SUBSTRATE, { test_c_row: { travels: false } })).toThrow();
    // Refused whole: a registration that fails adds nothing.
    expect(() =>
      registerKinds('test-c', { test_c_row: { travels: true }, test_b_row: { travels: false } }),
    ).toThrow();
    expect(isKind('test_c_row')).toBe(false);
  });

  it('refuses the same modality changing its answer', () => {
    registerKinds('test-d', { test_d_row: { travels: false } });
    expect(() => registerKinds('test-d', { test_d_row: { travels: true } })).toThrow(/differently/);
    expect(() =>
      registerKinds('test-d', { test_d_row: { travels: false, control: true } }),
    ).toThrow(/differently/);
    expect(travelsUnderGrant('test_d_row')).toBe(false);
  });

  it('refuses a name that is not a kind’s', () => {
    for (const name of ['', 'Glucose', 'a:b:c', 'post-1', ':post', 'x'.repeat(41)]) {
      expect(() => registerKinds('test-e', { [name]: { travels: false } })).toThrow(/kind name/);
    }
  });

  it('answers no for a kind nobody registered', () => {
    expect(isKind('test_never')).toBe(false);
    expect(travelsUnderGrant('test_never')).toBe(false);
    expect(isControlKind('test_never')).toBe(false);
    expect(modalityOf('test_never')).toBeUndefined();
    // Not a prototype key either.
    expect(isKind('constructor')).toBe(false);
    expect(travelsUnderGrant('__proto__')).toBe(false);
  });
});

// ADR-23 §5 as amended 2026-11-06, rule 4 (PLAN M50-11): no registered kind carries a number about a
// person, as no claim does.
describe('a kind that would score a person', () => {
  it('is refused, wherever in its schema the field sits', () => {
    for (const [kind, schema] of [
      ['test_score_top', z.object({ score: z.number() })],
      ['test_score_nested', z.object({ about: z.object({ trustScore: z.number() }) })],
      ['test_score_array', z.object({ reviews: z.array(z.object({ user_rating: z.number() })) })],
      [
        'test_score_union',
        z.union([z.object({ ok: z.boolean() }), z.object({ rank: z.number() })]),
      ],
      ['test_score_optional', z.object({ reputation: z.number().optional() })],
    ] as const)
      expect(() => registerKinds('test-scores', { [kind]: { travels: false, schema } })).toThrow(
        /scores a person/,
      );
  });

  it('is told apart from a measurement, by whole words of the field’s name', () => {
    expect(
      scoringFields(
        z.object({ valueMgdl: z.number(), trusted: z.array(z.string()), scored: z.boolean() }),
      ),
    ).toEqual([]);
    expect(scoringFields(z.object({ painScore: z.number() }))).toEqual(['painScore']);
    registerKinds(
      'test-measures',
      withSchemas(
        { test_measure: { travels: false } },
        { test_measure: z.object({ valueMgdl: z.number() }) },
      ),
    );
    expect(isKind('test_measure')).toBe(true);
  });

  it('is refused when a modality gives its schemas apart from its kinds, and decides nothing else', () => {
    registerKinds('test-later', { test_later: { travels: false } });
    expect(() =>
      registerKindSchemas('test-later', { test_later: z.object({ rating: z.number() }) }),
    ).toThrow(/scores a person/);
    registerKindSchemas('test-later', { test_later: z.object({ valueMgdl: z.number() }) });
    // A kind it does not own, or one nobody registered, is passed over: the schemas decide no travel.
    registerKindSchemas('test-later', {
      grant: z.object({ score: z.number() }),
      nobody_s: z.object({}),
    });
    expect(isKind('nobody_s')).toBe(false);
  });
});
