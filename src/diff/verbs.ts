/**
 * The first comparison of the differential runner (plan 0.3): which verbs each role serves.
 *
 * Upstream's `vt <role> verbs` answers `{ role, verbs }` from the daemon's registry. A verb upstream
 * serves and C does not is a capability gap, which ADR-0009 counts as a bug, so `missing` is vt's
 * build backlog. A verb C serves and upstream does not must be in `ADDED_VERBS`; anything else is
 * `unregistered`, which fails the check.
 *
 * @module
 */

import { ADDED_VERBS } from './register';

export type VerbLists = Readonly<Record<string, readonly string[]>>;

export interface RoleReport {
  readonly role: string;
  readonly upstream: number;
  readonly served: readonly string[];
  readonly missing: readonly string[];
  readonly added: readonly { readonly verb: string; readonly row: string }[];
  readonly unregistered: readonly string[];
}

export function verbReport(upstream: VerbLists, cosys: VerbLists): RoleReport[] {
  const roles = [...new Set([...Object.keys(upstream), ...Object.keys(cosys)])].sort();
  return roles.map((role) => {
    const u = new Set(upstream[role] ?? []);
    const c = [...(cosys[role] ?? [])].sort();
    const extra = c.filter((v) => !u.has(v));
    const allowed = (v: string) => ADDED_VERBS.find((a) => a.role === role && a.verb === v);
    return {
      role,
      upstream: u.size,
      served: c.filter((v) => u.has(v)),
      missing: [...u].filter((v) => !c.includes(v)).sort(),
      added: extra.flatMap((v) => {
        const a = allowed(v);
        return a ? [{ verb: v, row: a.row }] : [];
      }),
      unregistered: extra.filter((v) => !allowed(v)),
    };
  });
}

/** One line per role, for people: served of upstream's, and what is added under which row. */
export function summarise(report: readonly RoleReport[]): string {
  return report
    .map((r) => {
      const added = r.added.map((a) => `${a.verb} (${a.row})`).join(', ');
      const bad = r.unregistered.length ? `; UNREGISTERED: ${r.unregistered.join(', ')}` : '';
      return `${r.role}: ${r.served.length} of ${r.upstream} upstream verbs${added ? `; added ${added}` : ''}${bad}`;
    })
    .join('\n');
}
