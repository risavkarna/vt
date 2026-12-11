/**
 * Seeded scripts for the differential runner (ADR-0009): start three peers, one per role, then
 * draw calls from small sets so the interesting cases come up often: the wrong role, an unknown or
 * malformed verb, bad flags, `--json`, a stop, a call to a stopped peer, and a restart. Every
 * running peer is stopped at the end.
 *
 * Only verbs that are built, or that neither side serves, are drawn: a `todo` verb has nothing
 * to compare yet, and the ratchet keeps that list shrinking.
 *
 * @module
 */

import { gen, mulberry32 } from '@cosys/meta';

import type { Role } from '../../src/ctl/protocol';

export const PEERS = {
  officer: 'officer',
  'kh-a': 'keyholder',
  v1: 'voter',
} as const satisfies Record<string, Role>;
export type Label = keyof typeof PEERS;
const LABELS = Object.keys(PEERS) as Label[];
const ROLE_LIST: Role[] = ['officer', 'keyholder', 'voter'];

export type Step =
  | { readonly kind: 'start'; readonly label: Label }
  | {
      readonly kind: 'call';
      readonly label: Label;
      readonly role: Role;
      readonly verb: string;
      readonly flags: readonly string[];
    };

export const FLAGS: readonly (readonly string[])[] = [
  [],
  [],
  ['--json'],
  ['--x', '1'],
  ['extra'],
  ['-x'],
  ['--json=1'],
  ['--no-x'],
  ['--timeout-ms', 'abc'],
  ['--timeout-ms', '60000'],
  ['--args-json', '[1]'],
  ['--args-json', '{"x":1}'],
  ['--args-json', '{}'],
  ['--args-json', '{"x":1}', '--x', '2'],
  ['--x', '1', '--x', '2'],
];

/** Flag sets that parse to no verb arguments, so a `stop` with them stops the peer. */
const NO_ARGS = new Set(['', '--json', '--timeout-ms 60000', '--args-json {}']);

/** The built verbs of any role and `verbs`, three times as likely as one unknown and one malformed name. */
export const verbPool = (built: readonly string[]): string[] => [
  ...['verbs', ...built].flatMap((v) => [v, v, v]),
  'nope',
  'Bad_Verb',
];

export function makeScript(seed: number, built: readonly string[], calls = 24): Step[] {
  const r = mulberry32(seed);
  const steps: Step[] = LABELS.map((label) => ({ kind: 'start', label }));
  const running = new Set<Label>(LABELS);
  const pool = verbPool(built);
  for (let i = 0; i < calls; i++) {
    const label = gen.pick(LABELS)(r);
    if (!running.has(label) && r() < 0.5) {
      steps.push({ kind: 'start', label });
      running.add(label);
      continue;
    }
    const role = r() < 0.85 ? PEERS[label] : gen.pick(ROLE_LIST)(r);
    const verb = gen.pick(pool)(r);
    // A stop is rarer than a read, so most calls find their peer up.
    if (verb === 'stop' && r() < 0.6) {
      i--;
      continue;
    }
    const flags = gen.pick(FLAGS)(r);
    steps.push({ kind: 'call', label, role, verb, flags });
    if (verb === 'stop' && role === PEERS[label] && NO_ARGS.has(flags.join(' ')))
      running.delete(label);
  }
  for (const label of LABELS)
    if (running.has(label))
      steps.push({ kind: 'call', label, role: PEERS[label], verb: 'stop', flags: [] });
  return steps;
}
