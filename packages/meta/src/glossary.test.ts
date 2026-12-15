import { describe, expect, it } from 'vitest';

import { GRANT } from './access';
import { COLLISIONS, GLOSSARY, conceptOfKind, glossaryRegistry, termOfKind } from './glossary';
import { conceptKey } from './macer';

describe('the shared glossary', () => {
  it('names the six first terms once each, every concept organisational and admitted', () => {
    expect(GLOSSARY.map((t) => t.term)).toEqual([
      'team',
      'role',
      'policy',
      'circle',
      'seal',
      'grant',
    ]);
    const reg = glossaryRegistry();
    expect(reg.concepts()).toHaveLength(6);
    for (const t of GLOSSARY) expect(t.concept.metatype).toBe('organisational');
  });

  it('a concept may have more than one kind: grant and revoke are both records of grant', () => {
    expect(conceptOfKind('record', 'grant')).toBe('grant@1');
    expect(conceptOfKind('record', 'revoke')).toBe('grant@1');
    expect(conceptKey(GLOSSARY.find((t) => t.term === 'grant')!.concept)).toBe(GRANT);
    expect(termOfKind('record', 'glucose')).toBeUndefined();
  });

  it('a kind belongs to at most one term', () => {
    for (const family of ['record', 'vt'] as const) {
      const all = GLOSSARY.flatMap((t) => t.kinds[family] ?? []);
      expect(new Set(all).size).toBe(all.length);
    }
  });

  it('every label is filled in both languages, and the two collisions are named', () => {
    for (const t of GLOSSARY) {
      expect(t.en.length).toBeGreaterThan(0);
      expect(t.ne.length).toBeGreaterThan(0);
      expect(t.means).not.toMatch(/—/);
    }
    expect(COLLISIONS.map((c) => c.as)).toEqual(['ref role', 'key share']);
  });
});
