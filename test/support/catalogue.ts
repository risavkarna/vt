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
  readonly status: VerbStatus;
}

export function verbRows(text = doc('verbs.md')): VerbRow[] {
  const rows: VerbRow[] = [];
  for (const line of text.split('\n')) {
    const m =
      /^\| (officer|keyholder|voter) \| `([a-z0-9-]+)` \|.*\| (todo|built|bisimilar|deviation) \|$/.exec(
        line,
      );
    if (m) rows.push({ role: m[1] as Role, verb: m[2] as string, status: m[3] as VerbStatus });
  }
  return rows;
}

/** The verbs of a role that are built (any status but `todo`). */
export const builtVerbs = (role: Role, rows = verbRows()): string[] =>
  rows
    .filter((r) => r.role === role && r.status !== 'todo')
    .map((r) => r.verb)
    .sort();

/** Every law id in the catalogue's tables, in order. */
export function lawIds(text = doc('laws.md')): string[] {
  const ids: string[] = [];
  for (const line of text.split('\n')) {
    const m = /^\| ([A-HT]\d{1,2}) \|/.exec(line);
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
