/**
 * The lens laws for `Translation` (ADR-37 §12, L2), on the MACER side: GetPut and PutGet on whole
 * logs for a co-signed translation, injectivity for a read-only one, and each concept's body map
 * checked with the same kit the ADR-02 payload lenses use (`@cosys/record/testing/lens-laws`).
 */
import { assertLossless, fc } from '@cosys/record/testing/lens-laws';
import { describe, expect, it } from 'vitest';

import { gen, injectiveLaw, LawFailure, lensLaws, naturality, type Gen } from './laws';
import { PenLog } from './log';
import type { Rec } from './macer';
import type { View } from './model';
import {
  bodyLens,
  complementOf,
  getPut,
  injective,
  putLog,
  translateLog,
  type Translation,
} from './nat';
import { AUTHORS, ENTITIES, STAMPS } from './testing';

type Note = { readonly text: string; readonly pinned: boolean };
type Memo = { readonly body: string; readonly flag: 'pinned' | 'plain' };
type Body = Note | Memo | { readonly label: string };

const TEXTS = ['', 'a', 'b c', 'नमस्ते'] as const;
const ROLES = ['about', 'reply_to'] as const;

/** Records of `note@1` (mapped) and `tag@1` (not mapped), with refs, so the complement is never empty for long. */
const recordGen: Gen<Rec<Body>> = (r) => {
  const concept = gen.pick(['note@1', 'note@1', 'tag@1'])(r);
  const body: Body =
    concept === 'note@1'
      ? { text: gen.pick(TEXTS)(r), pinned: gen.pick([true, false])(r) }
      : { label: gen.pick(TEXTS)(r) };
  const author = gen.pick(AUTHORS)(r);
  const entity = gen.pick(ENTITIES)(r);
  const stamp = gen.pick(STAMPS)(r);
  const refs = gen.array(
    (q) => ({ role: gen.pick(ROLES)(q), target: gen.pick(ENTITIES)(q) }),
    2,
  )(r);
  return {
    id: `${concept}/${author}/${entity}/${stamp}/${JSON.stringify(body)}/${JSON.stringify(refs)}`,
    concept,
    author,
    stamp,
    entity,
    refs,
    body,
  };
};
const logs: Gen<PenLog<Body>> = (r) => PenLog.of(gen.array(recordGen, 8)(r));

const toMemo = (n: Note): Memo => ({ body: n.text, flag: n.pinned ? 'pinned' : 'plain' });
const toNote = (m: Memo): Note => ({ text: m.body, pinned: m.flag === 'pinned' });

const back: Translation<Body, Body> = {
  name: 'memo-to-note',
  concepts: { 'memo@1': 'note@1' },
  body: (_c, b) => toNote(b as Memo),
  role: (x) => (x === 'subject' ? 'about' : x === 'answers' ? 'reply_to' : x),
};
const cosigned: Translation<Body, Body> = {
  name: 'note-to-memo',
  concepts: { 'note@1': 'memo@1' },
  body: (_c, b) => toMemo(b as Note),
  role: (x) => (x === 'about' ? 'subject' : x === 'reply_to' ? 'answers' : x),
  back,
};

describe('a co-signed translation is a well-behaved lens on logs', () => {
  it('GetPut and PutGet hold on generated logs', () => {
    expect(() => lensLaws(cosigned, logs, { runs: 300 })).not.toThrow();
  });

  it('keeps the records it does not map: they are the complement put restores', () => {
    const log = logs(() => 0.9);
    const put = putLog(cosigned, translateLog(cosigned, log), log);
    expect(complementOf(cosigned, put).records()).toEqual(complementOf(cosigned, log).records());
  });

  it('each body map passes the ADR-02 kit for a lossless lens', () => {
    const note = fc.record({ text: fc.string(), pinned: fc.boolean() });
    const memo = fc.record({
      body: fc.string(),
      flag: fc.constantFrom('pinned' as const, 'plain' as const),
    });
    expect(() => assertLossless(bodyLens(cosigned, 'note@1') as never, note, memo)).not.toThrow();
  });

  it('commutes with a view: the count of pinned notes is the count of pinned memos', () => {
    const pinnedNotes: View<number, Body> = {
      name: 'pinned notes',
      of: (rs) => rs.filter((r) => r.concept === 'note@1' && (r.body as Note).pinned).length,
    };
    const pinnedMemos: View<number, Body> = {
      name: 'pinned memos',
      of: (rs) =>
        rs.filter((r) => r.concept === 'memo@1' && (r.body as Memo).flag === 'pinned').length,
    };
    expect(() => naturality(cosigned, pinnedNotes, pinnedMemos, (n) => n, logs)).not.toThrow();
  });
});

describe('a translation that loses something fails the laws, so the tests can tell', () => {
  it('a role map that sends two roles to one breaks GetPut', () => {
    const merging: Translation<Body, Body> = {
      ...cosigned,
      name: 'merging roles',
      role: () => 'subject',
    };
    expect(() => lensLaws(merging, logs)).toThrow(LawFailure);
  });

  it('a body map that drops a field breaks GetPut', () => {
    const dropping: Translation<Body, Body> = {
      ...cosigned,
      name: 'drops pinned',
      body: (_c, b) => ({ body: (b as Note).text, flag: 'plain' }),
    };
    expect(() => lensLaws(dropping, logs)).toThrow(LawFailure);
  });

  it('a read-only translation is never put through', () => {
    const { back: _, ...readOnly } = cosigned;
    const log = logs(() => 0.5);
    expect(getPut(readOnly, log)).toBe(false);
    expect(() => putLog(readOnly, translateLog(readOnly, log), log)).toThrow(/read only/);
  });
});

describe('a read-only translation keeps records apart', () => {
  const { back: _, ...readOnly } = cosigned;

  it('injectivity holds when the body map loses nothing', () => {
    expect(() => injectiveLaw(readOnly, logs, { runs: 300 })).not.toThrow();
  });

  it('injectivity fails when two notes read as one memo', () => {
    const lossy: Translation<Body, Body> = {
      ...readOnly,
      name: 'drops text',
      body: (_c, b) => ({ body: '', flag: (b as Note).pinned ? 'pinned' : 'plain' }),
    };
    const a: Rec<Body> = {
      id: 'a',
      concept: 'note@1',
      author: 'ana',
      stamp: 1,
      entity: 'e1',
      refs: [],
      body: { text: 'x', pinned: true },
    };
    const b: Rec<Body> = { ...a, id: 'b', body: { text: 'y', pinned: true } };
    expect(injective(lossy, PenLog.of([a, b]))).toBe(false);
    expect(injective(readOnly, PenLog.of([a, b]))).toBe(true);
  });
});
