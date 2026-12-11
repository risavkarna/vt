/**
 * The verbs the script runner offers that upstream `vt` does not, each under the deviation row that
 * allows it (`docs/spec/deviations.md`). A verb upstream lacks and this list does not name is a bug
 * (ADR-0009); `test/script/added-verbs.test.ts` checks both. The roles are upstream's, plus `tsa`:
 * the witness doubles X3 adds.
 *
 * @module
 */

export type Role = 'officer' | 'keyholder' | 'voter' | 'tsa';

export interface AddedVerb {
  readonly role: Role;
  readonly verb: string;
  readonly row: string;
}

export const ADDED_VERBS: readonly AddedVerb[] = [
  { role: 'tsa', verb: 'stamp', row: 'X3' },
  { role: 'officer', verb: 'roll-final', row: 'X4' },
  { role: 'voter', verb: 'drafts', row: 'X5' },
  { role: 'officer', verb: 'anchor', row: 'X5' },
];
