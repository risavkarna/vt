/**
 * Reads the two catalogues the ratchet keeps honest: the verbs (`docs/spec/verbs.md`, one row per
 * upstream verb with its status) and the laws (`docs/spec/laws.md`, one row per law, and the
 * `ratchet` block listing the laws vt does not keep yet).
 *
 * @module
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type { Role } from '../../src/ctl/protocol';

const doc = (name: string): string =>
  readFileSync(fileURLToPath(new URL(`../../docs/spec/${name}`, import.meta.url)), 'utf8');

export type VerbStatus = 'todo' | 'built' | 'bisimilar' | 'deviation';

export interface VerbRow {
  readonly role: Role;
  readonly verb: string;
  readonly track: string;
  readonly status: VerbStatus;
}

export function verbRows(text = doc('verbs.md')): VerbRow[] {
  const rows: VerbRow[] = [];
  for (const line of text.split('\n')) {
    const m =
      /^\| (officer|keyholder|voter) \| `([a-z0-9-]+)` \|.*\| ([^|]+) \| (todo|built|bisimilar|deviation) \|$/.exec(
        line,
      );
    if (m)
      rows.push({
        role: m[1] as Role,
        verb: m[2] as string,
        track: (m[3] as string).trim(),
        status: m[4] as VerbStatus,
      });
  }
  return rows;
}

/** One line of the tally: a track's verbs, or all of them, counted by status. */
export interface Tally {
  readonly verbs: number;
  /** Served by vt: any status but `todo`. */
  readonly implemented: number;
  readonly bisimilar: number;
  readonly deviation: number;
  readonly built: number;
  readonly todo: number;
}

/** The tally the rows give, by track in order and then `All`. */
export function tallyOf(rows: readonly VerbRow[]): Map<string, Tally> {
  const count = (of: readonly VerbRow[]): Tally => {
    const n = (s: VerbStatus): number => of.filter((r) => r.status === s).length;
    return {
      verbs: of.length,
      implemented: of.length - n('todo'),
      bisimilar: n('bisimilar'),
      deviation: n('deviation'),
      built: n('built'),
      todo: n('todo'),
    };
  };
  const out = new Map<string, Tally>();
  for (const track of [...new Set(rows.map((r) => r.track))].sort())
    out.set(track, count(rows.filter((r) => r.track === track)));
  out.set('All', count(rows));
  return out;
}

/** The tally `verbs.md` states, read from its table. */
export function statedTally(text = doc('verbs.md')): Map<string, Tally> {
  const out = new Map<string, Tally>();
  for (const line of text.split('\n')) {
    const m = /^\| (\d [a-z ]+|All) \| (\d+) \| (\d+) \| (\d+) \| (\d+) \| (\d+) \| (\d+) \|$/.exec(
      line,
    );
    if (!m) continue;
    const [verbs, implemented, bisimilar, deviation, built, todo] = m.slice(2).map(Number) as [
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    out.set(m[1] as string, { verbs, implemented, bisimilar, deviation, built, todo });
  }
  return out;
}

/** The verbs of a role that are built (any status but `todo`). */
export const builtVerbs = (role: Role, rows = verbRows()): string[] =>
  rows
    .filter((r) => r.role === role && r.status !== 'todo')
    .map((r) => r.verb)
    .sort();

/**
 * The verbs a differential script may call: built verbs except registered deviations.
 *
 * A deviation answer differs from upstream's by registration, so drawing it would make every
 * seeded script fail for a reason already recorded in `docs/spec/deviations.md` (for example
 * `replace-signing-key`, X11). Deviation verbs are still served, still listed by `verbs`, and
 * still covered by their own verb tests; they are simply not drawn here. Built (not yet
 * bisimilar) verbs are drawn, so their refusals and successes compare until the ratchet moves.
 */
export const scriptVerbs = (rows = verbRows()): string[] =>
  [
    ...new Set(
      rows.filter((r) => r.status !== 'todo' && r.status !== 'deviation').map((r) => r.verb),
    ),
  ].sort();

/** The verbs registered as deviations (status `deviation`): served, not drawn by scripts. */
export const deviationVerbs = (rows = verbRows()): string[] =>
  [...new Set(rows.filter((r) => r.status === 'deviation').map((r) => r.verb))].sort();

/** Every law id in the catalogue's tables, in order. */
export function lawIds(text = doc('laws.md')): string[] {
  const ids: string[] = [];
  for (const line of text.split('\n')) {
    const m = /^\| ([A-Z]\d{1,2}) \|/.exec(line);
    if (m && !ids.includes(m[1] as string)) ids.push(m[1] as string);
  }
  return ids;
}

/** The laws vt does not keep yet: the ids inside the catalogue's ```ratchet block. */
export function notYet(text = doc('laws.md')): string[] {
  const block = /```ratchet\n([\s\S]*?)```/.exec(text);
  if (!block) throw new Error('laws.md has no ratchet block');
  return (block[1] as string)
    .split('\n')
    .filter((l) => l.startsWith('not yet:'))
    .flatMap((l) => l.slice('not yet:'.length).trim().split(/\s+/))
    .filter((id) => id !== '');
}
