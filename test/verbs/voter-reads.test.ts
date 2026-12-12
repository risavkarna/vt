/**
 * The voter's reads derive what upstream's shared workflows derive: the lifecycle from the last
 * passed timeline event, and the registration form, one question a kind in kind order.
 */

import { expect, test } from 'vitest';

import { cliTimeline } from '../../src/election/setup';
import { finestStage, formOf, lifecycleOf } from '../../src/verbs/voter-reads';

test('the lifecycle is the stage of the last event that has passed', () => {
  const { timeline: t } = cliTimeline(0, 600_000, 480_000);
  expect(finestStage(t, -1)).toBe(null);
  expect(lifecycleOf(t, -1)).toBe('Upcoming');
  expect(lifecycleOf(t, t.registrationEnds)).toBe('Upcoming');
  expect(lifecycleOf(t, t.votingStarts)).toBe('Open');
  expect(lifecycleOf(t, t.releasingKeys)).toBe('ReleasingKeys');
  expect(lifecycleOf(t, t.validation)).toBe('Validation');
  expect(lifecycleOf(t, t.closed)).toBe('Complete');
});

test('the form keeps one question a kind, in kind order, and defaults when no row is usable', () => {
  const row = (fieldName: string, tier = 'public', requirement = 'required') => ({
    fieldName,
    tier,
    requirement,
  });
  expect(
    formOf([row('Ward'), row('email', 'private', 'optional'), row('first_name'), row('FirstName')]),
  ).toEqual([
    { fieldName: 'first_name', kind: 'firstName', tier: 'public', required: true },
    { fieldName: 'email', kind: 'email', tier: 'private', required: false },
    { fieldName: 'Ward', kind: 'custom', tier: 'public', required: true },
  ]);
  const defaults = formOf([row('x', 'secret')]);
  expect(defaults.map((f) => f.fieldName)).toEqual([
    'firstName',
    'lastName',
    'dob',
    'email',
    'phone',
    'addressLine1',
    'addressLine2',
    'addressLine3',
  ]);
});
