import { describe, expect, it } from 'vitest';

import { isAuthoredByAnother, registerKinds } from './kinds';
import type { SyncEntry } from './row';
import {
  grantPayloadSchema,
  isGrantScopeKind,
  isRevocableKind,
  keptRecordSchema,
  registerKeptCategories,
  revocationScopeSchema,
} from './schema/sharing';
import {
  FULL_VIEW,
  isView,
  isViewKind,
  projectsItself,
  registeredViews,
  registerViews,
  scopeKindsOf,
  viewSpec,
  companionsOf,
  type RowView,
} from './views';

/**
 * The view registry and the shapes that ask it (2026-10-22), with a modality nobody has named:
 * a record kind that travels, a projection of it, and a row another unit signs. Nothing here is
 * the health modality's; `@tapp/record`'s `sharing.test.ts` holds its registrations to its enums.
 */

registerKinds('test-views', {
  test_v_record: { travels: true },
  'test_v:shown': { travels: true },
  test_v_private: { travels: false },
  test_v_signed: { travels: false, authoredByAnother: true },
});

const row = (kind: string): SyncEntry => ({
  id: '01K5RJ4Z9P8Q7M6N5T4V3W2X1Y',
  kind,
  occurredAt: '2026-10-22T10:00:00+05:45',
  recordedAt: '2026-10-22T10:00:00+05:45',
  deviceId: 'd',
  source: 'manual',
  supersedesId: null,
  targetId: null,
  payload: '{}',
  glucoseMgdl: null,
  aiModelId: null,
  aiSuggestion: null,
});

const shown: RowView = {
  name: 'test_v_shown',
  attachments: false,
  project: (source) =>
    source.kind === 'test_v_record' ? { ...source, kind: 'test_v:shown' } : null,
};

describe('the view registry', () => {
  it('starts with the substrate’s full view, which passes every row as it is', () => {
    expect(registeredViews().find((view) => view.view === 'full')).toEqual({
      view: 'full',
      modality: 'substrate',
      reads: '*',
      writes: null,
    });
    expect(viewSpec('full')?.make({})).toBe(FULL_VIEW);
    expect(projectsItself(FULL_VIEW, row('test_v_record'))).toBe(true);
  });

  it('takes a modality’s view, and makes it with the context the app hands over', () => {
    const spec = { reads: 'test_v_record', writes: 'test_v:shown', make: () => shown };
    registerViews('test-views', { test_v_shown: spec });
    registerViews('test-views', { test_v_shown: spec });
    expect(isView('test_v_shown')).toBe(true);
    expect(isViewKind('test_v:shown')).toBe(true);
    expect(isViewKind('test_v_record')).toBe(false);
    expect(viewSpec('test_v_shown')?.make({}).project(row('test_v_record'))?.kind).toBe(
      'test_v:shown',
    );
    expect(projectsItself(shown, row('test_v_record'))).toBe(false);
  });

  it('scopes a projected row by the kind it was made from, and any other by its own', () => {
    expect(scopeKindsOf('test_v:shown')).toEqual(['test_v:shown', 'test_v_record']);
    expect(scopeKindsOf('test_v_record')).toEqual(['test_v_record']);
    expect(scopeKindsOf('unregistered')).toEqual(['unregistered']);
  });

  it('refuses a view another modality owns, a changed answer, a bad name, and kinds nobody registered', () => {
    const spec = { reads: 'test_v_record', writes: null, make: () => FULL_VIEW };
    expect(() => registerViews('test-other', { test_v_shown: spec })).toThrow(/already test-views/);
    expect(() => registerViews('test-other', { full: spec })).toThrow(/already substrate/);
    expect(() => registerViews('test-views', { test_v_shown: spec })).toThrow(/twice, differently/);
    expect(() => registerViews('test-views', { 'Not a name': spec })).toThrow(/not a view name/);
    expect(() => registerViews('test-views', { test_v_x: { ...spec, reads: 'nobody' } })).toThrow(
      /reads `nobody`/,
    );
    expect(() => registerViews('test-views', { test_v_y: { ...spec, writes: 'nobody' } })).toThrow(
      /writes `nobody`/,
    );
    expect(() => registerViews('substrate', { test_v_z: spec })).toThrow(/its own views/);
  });
});

describe('the shapes that ask the registries', () => {
  const PEER = 'a'.repeat(64);

  it('let a grant name a registered view and scope by a record, never by a projection', () => {
    expect(
      grantPayloadSchema.safeParse({ peer: PEER, view: 'test_v_shown', attachments: false })
        .success,
    ).toBe(true);
    expect(
      grantPayloadSchema.safeParse({ peer: PEER, view: 'nobody', attachments: false }).success,
    ).toBe(false);
    expect(isGrantScopeKind('test_v_record')).toBe(true);
    expect(isGrantScopeKind('test_v:shown')).toBe(false);
    expect(isGrantScopeKind('test_v_private')).toBe(false);
    const scoped = (kinds: string[]) =>
      grantPayloadSchema.safeParse({ peer: PEER, view: 'full', kinds, attachments: false }).success;
    expect(scoped(['test_v_record'])).toBe(true);
    expect(scoped(['test_v:shown'])).toBe(false);
  });

  it('let a revocation reach what a peer can hold: records and projections, not private or control rows', () => {
    expect(isRevocableKind('test_v_record')).toBe(true);
    expect(isRevocableKind('test_v:shown')).toBe(true);
    expect(isRevocableKind('test_v_private')).toBe(false);
    expect(isRevocableKind('grant')).toBe(false);
    expect(
      revocationScopeSchema.safeParse({ deviceIds: ['d'], kinds: ['test_v:shown'] }).success,
    ).toBe(true);
    expect(
      revocationScopeSchema.safeParse({ deviceIds: ['d'], kinds: ['test_v_private'] }).success,
    ).toBe(false);
  });

  it('know a row another unit signed', () => {
    expect(isAuthoredByAnother('test_v_signed')).toBe(true);
    expect(isAuthoredByAnother('test_v_record')).toBe(false);
  });

  it('let a receipt keep only registered categories, each for at least its minimum', () => {
    registerKeptCategories('test-views', {
      test_v_ledger: { minRetentionYears: 7 },
      test_v_note: { minRetentionYears: 1 },
    });
    registerKeptCategories('test-views', { test_v_ledger: { minRetentionYears: 7 } });
    const kept = (categories: string[], retentionYears: number) =>
      keptRecordSchema.safeParse({ categories, clinicRows: 0, retentionYears }).success;
    expect(kept(['test_v_note'], 1)).toBe(true);
    expect(kept(['test_v_ledger', 'test_v_note'], 7)).toBe(true);
    expect(kept(['test_v_ledger', 'test_v_note'], 6)).toBe(false);
    expect(kept(['nobody'], 10)).toBe(false);
    expect(() =>
      registerKeptCategories('test-other', { test_v_ledger: { minRetentionYears: 7 } }),
    ).toThrow(/already test-views/);
    expect(() =>
      registerKeptCategories('test-views', { test_v_ledger: { minRetentionYears: 8 } }),
    ).toThrow(/twice, differently/);
    expect(() =>
      registerKeptCategories('test-views', { test_v_zero: { minRetentionYears: 0 } }),
    ).toThrow(/1 to 50 years/);
  });
});

describe('what a view puts beside its rows', () => {
  it('is nothing for a view with no companion, and each distinct one once, in order', () => {
    const rows = ['a', 'b', 'c', 'd'].map((id) => ({ ...row('test_v_record'), id }));
    expect(companionsOf(shown, rows)).toEqual([]);
    const beside: RowView = {
      ...shown,
      companion: (source) => (source.id === 'b' ? undefined : { entry: source.id === 'd' ? 'two' : 'one' }),
    };
    expect(companionsOf(beside, rows)).toEqual([{ entry: 'one' }, { entry: 'two' }]);
  });
});
