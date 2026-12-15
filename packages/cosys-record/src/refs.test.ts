import { describe, expect, it } from 'vitest';

import { ASSERT_CLAIMS, isAssertClaim } from './claims';
import {
  CORE_REF_ROLES,
  SUBSTRATE,
  blobRef,
  columnRefs,
  entryRef,
  incidenceSchema,
  isRefRole,
  keyRef,
  normaliseRefs,
  refRoles,
  registerRefRoles,
} from './refs';

const ROW = '01K5RJ4Z9P8Q7M6N5T4V3W2X1Y';
const OTHER = '01K5RJ4Z9P8Q7M6N5T4V3W2X1Z';
const KEY = 'a'.repeat(64);

describe('the role vocabulary', () => {
  it('starts with the core, owned by the substrate', () => {
    for (const role of CORE_REF_ROLES) expect(isRefRole(role)).toBe(true);
    const core = refRoles().filter((entry) => entry.modality === SUBSTRATE);
    expect(core.map((entry) => entry.role).sort()).toEqual([...CORE_REF_ROLES].sort());
  });

  it('takes a modality’s roles, and the same roles again from the same modality', () => {
    registerRefRoles('test-modality-a', ['test_alpha']);
    registerRefRoles('test-modality-a', ['test_alpha']);
    expect(isRefRole('test_alpha')).toBe(true);
    expect(refRoles().find((entry) => entry.role === 'test_alpha')?.modality).toBe(
      'test-modality-a',
    );
  });

  it('refuses a role another modality owns, the core included', () => {
    registerRefRoles('test-modality-b', ['test_beta']);
    expect(() => registerRefRoles('test-modality-c', ['test_beta'])).toThrow(/test-modality-b/);
    expect(() => registerRefRoles('test-modality-c', ['supersedes'])).toThrow(/substrate/);
    expect(() => registerRefRoles(SUBSTRATE, ['test_gamma'])).toThrow();
  });

  it('refuses a name that is not a role name, and registers nothing from that call', () => {
    expect(() => registerRefRoles('test-modality-d', ['test_delta', 'Not A Role'])).toThrow();
    expect(isRefRole('test_delta')).toBe(false);
  });
});

describe('an incidence', () => {
  it('defaults its kind to an entry', () => {
    expect(incidenceSchema.parse({ role: 'supersedes', to: ROW })).toEqual(
      entryRef('supersedes', ROW),
    );
  });

  it('is refused with a role nobody registered', () => {
    expect(incidenceSchema.safeParse({ role: 'unregistered_role', to: ROW }).success).toBe(false);
  });

  it('is refused when the target does not have its kind’s shape', () => {
    expect(incidenceSchema.safeParse(keyRef('peer', KEY)).success).toBe(true);
    expect(incidenceSchema.safeParse(keyRef('peer', 'A'.repeat(64))).success).toBe(false);
    expect(incidenceSchema.safeParse(entryRef('supersedes', 'short')).success).toBe(false);
    expect(incidenceSchema.safeParse(blobRef('attachment', 'f'.repeat(64))).success).toBe(true);
    expect(
      incidenceSchema.safeParse({ role: 'origin', to: 'fhir:Observation/123', kind: 'origin' })
        .success,
    ).toBe(true);
    expect(
      incidenceSchema.safeParse({ role: 'origin', to: 'no protocol', kind: 'origin' }).success,
    ).toBe(false);
    expect(
      incidenceSchema.safeParse({ role: 'origin', to: 'gopher:menu/1', kind: 'origin' }).success,
    ).toBe(false);
  });

  it('is strict', () => {
    expect(incidenceSchema.safeParse({ role: 'supersedes', to: ROW, weight: 1 }).success).toBe(
      false,
    );
  });
});

describe('the refs every row has from its columns', () => {
  it('names the row an edit replaces, the row a tombstone hides, and each attachment', () => {
    const sha = 'f'.repeat(64);
    expect(columnRefs({ supersedesId: ROW, targetId: null }, [sha])).toEqual([
      entryRef('supersedes', ROW),
      blobRef('attachment', sha),
    ]);
    expect(columnRefs({ supersedesId: null, targetId: OTHER })).toEqual([
      entryRef('retracts', OTHER),
    ]);
    expect(columnRefs({ supersedesId: null, targetId: null })).toEqual([]);
  });
});

describe('the order a list is kept in', () => {
  it('is by role, then target, whatever order the refs were derived in, with duplicates dropped', () => {
    const refs = [
      keyRef('peer', KEY),
      entryRef('supersedes', OTHER),
      entryRef('supersedes', ROW),
      keyRef('peer', KEY),
    ];
    expect(normaliseRefs(refs)).toEqual([
      keyRef('peer', KEY),
      entryRef('supersedes', ROW),
      entryRef('supersedes', OTHER),
    ]);
    expect(normaliseRefs([...refs].reverse())).toEqual(normaliseRefs(refs));
  });
});

describe('the claims', () => {
  it('are the seven ADR-23 §5 names, ADR-25’s vetting, ADR-27’s sink and ADR-24’s rotation, and none of them is a measure', () => {
    expect(ASSERT_CLAIMS).toEqual([
      'licensed_clinic',
      'operated_by',
      'bridge_of',
      'paired_with',
      'revoked',
      'same_as',
      'witnessed',
      'vetted_by',
      'sink_for',
      'rotated',
    ]);
    for (const claim of ASSERT_CLAIMS)
      expect(claim).not.toMatch(/score|rank|rating|level|weight|trust/);
    expect(isAssertClaim('paired_with')).toBe(true);
    expect(isAssertClaim('trust_score')).toBe(false);
  });
});
