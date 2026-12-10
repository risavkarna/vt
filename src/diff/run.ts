/**
 * The differential runner's first pass (plan 0.3): the read verbs `verbs` and `readback` on each
 * upstream role, then `stop`. It starts its own upstream daemons and stops them.
 *
 * @module
 */

import { verbList } from '../cli/verbs';
import { Names, normalise } from './normalise';
import { Upstream, type UpstreamRole } from './upstream';
import { verbReport, type RoleReport, type VerbLists } from './verbs';

const ROLES: readonly UpstreamRole[] = ['officer', 'keyholder', 'voter'];

export interface ReadVerbsResult {
  readonly upstream: VerbLists;
  readonly report: RoleReport[];
  /** Upstream's `readback` per role, normalised: the shape C's `readback` has to match (X8). */
  readonly readback: Readonly<Record<string, unknown>>;
  /** Exit codes of `verbs`, `readback`, `stop` and an unknown verb, per role. */
  readonly codes: Readonly<Record<string, readonly number[]>>;
}

export async function readVerbs(up: Upstream): Promise<ReadVerbsResult> {
  const upstream: Record<string, string[]> = {};
  const readback: Record<string, unknown> = {};
  const codes: Record<string, number[]> = {};
  const names = new Names();
  for (const role of ROLES) await up.start(role);
  try {
    for (const role of ROLES) {
      const v = await up.call(role, 'verbs');
      const r = await up.call(role, 'readback');
      const unknown = await up.call(role, 'no-such-verb');
      upstream[role] = ((v.answer as { verbs?: string[] }).verbs ?? []).slice().sort();
      readback[role] = normalise(r.answer, names);
      codes[role] = [v.code, r.code, unknown.code];
    }
  } finally {
    for (const role of ROLES) {
      const s = await up.call(role, 'stop');
      (codes[role] ??= []).push(s.code);
    }
  }
  const cosys = { officer: verbList('officer'), voter: verbList('voter'), tsa: verbList('tsa') };
  return { upstream, report: verbReport(upstream, cosys), readback, codes };
}
