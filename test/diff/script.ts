/**
 * Seeded scripts for the differential runner (ADR-0009): start three peers, one per role, then
 * draw calls from small sets so the interesting cases come up often: the wrong role, an unknown or
 * malformed verb, bad flags, `--json`, a stop, a call to a stopped peer, and a restart. Every
 * running peer is stopped at the end. A verb that takes arguments draws its own well-formed ones
 * more often than not: a script names an approval token file and the network a peer founded last
 * as `$token` and `$net`, and the election it created last as `$election`, which each side makes at
 * run time (`sides.ts`).
 *
 * Only verbs that are built, or that neither side serves, are drawn: a `todo` verb has nothing
 * to compare yet, and the ratchet keeps that list shrinking.
 *
 * @module
 */

import { gen, mulberry32 } from '@cosys/meta';

import type { Role } from '../../src/ctl/protocol';
import { verbRows } from '../support/catalogue';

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

/** A flag value each side makes when it runs the script: its approval token file. */
export const TOKEN = '$token';
/** A flag value each side makes: the hash of the network the peer founded last. */
export const NET = '$net';
/** A flag value each side makes: the id of the election the peer created last. */
export const ELECTION = '$election';
/** The election id a call names before its peer has created one. */
export const NO_ELECTION = 'election-0';
/** The network hash a call names before its peer has founded one. */
export const NO_NET = '0'.repeat(32);

/** Each verb's own well-formed flags, drawn three times in five. */
export const VERB_FLAGS: Readonly<Record<string, readonly (readonly string[])[]>> = {
  found: [
    ['--name', 'River Town', '--token-file', TOKEN],
    [
      '--name',
      'Hill',
      '--token-file',
      TOKEN,
      '--election-type',
      'adhoc',
      '--admin-name',
      'Asha Rai',
      '--admin-title',
      'Clerk',
    ],
    [
      '--name',
      'Lake',
      '--token-file',
      TOKEN,
      '--domain',
      'lake.example',
      '--authority-name',
      'Lake Board',
    ],
    ['--name', 'River Town'],
    ['--name', '!bad', '--token-file', TOKEN],
  ],
  'authority-id': [
    ['--network-hash', NET],
    ['--network-hash', 'abc'],
  ],
  network: [
    ['--network', NET],
    ['--network', NET, '--json'],
    ['--network', NET, '--x', '1'],
  ],
  admin: [
    ['--network', NET],
    ['--network', NET, '--json'],
    ['--network', 'abc'],
  ],
  'create-election': [
    ['--network', NET, '--token-file', TOKEN, '--lead-ms', '90000', '--window-ms', '60000'],
    [
      '--network',
      NET,
      '--token-file',
      TOKEN,
      '--title',
      'Board 2027',
      '--keyholders',
      'kh-a,kh-b,kh-c',
      '--threshold',
      '3',
      '--type',
      'adhoc',
      '--tags',
      'board,annual',
    ],
    ['--network', NET, '--token-file', TOKEN, '--threshold', '1'],
    ['--network', NET, '--token-file', TOKEN, '--keyholders', 'kh-a,KH-A'],
    ['--network', NET, '--token-file', TOKEN, '--lead-ms', '1000'],
    ['--network', NET, '--title', 'No token'],
  ],
  'ballot-submit': [
    ['--network', NET, '--election', ELECTION, '--token-file', TOKEN],
    ['--network', NET, '--election', ELECTION, '--token-file', TOKEN, '--description', 'Chair'],
    ['--network', NET, '--election', ELECTION, '--token-file', TOKEN, '--ballot-id', 'bad id'],
    ['--network', NET, '--election', ELECTION, '--token-file', TOKEN, '--ballot-file', 'b.json'],
    ['--network', NET, '--election', 'election-1', '--token-file', TOKEN],
    ['--network', NET, '--token-file', TOKEN],
  ],
  election: [
    ['--network', NET, '--election', ELECTION],
    ['--network', NET, '--election', 'election-1'],
    ['--network', NET, '--election', 'bad id'],
    ['--network', NET],
  ],
  elections: [
    ['--network', NET],
    ['--network', NET, '--json'],
    ['--network', NET, '--x', '1'],
  ],
};

/** Flag sets that parse to no verb arguments, so a `stop` with them stops the peer. */
const NO_ARGS = new Set(['', '--json', '--timeout-ms 60000', '--args-json {}']);

/** The built verbs of any role and `verbs`, three times as likely as one unknown and one malformed name. */
export const verbPool = (built: readonly string[]): string[] => [
  ...['verbs', ...built].flatMap((v) => [v, v, v]),
  'nope',
  'Bad_Verb',
];

/**
 * The officer's happy path, in the order each verb needs the one before, then each other role's
 * `readback` and `stop`: seed 0's script. Random
 * scripts reach a verb that needs an election rarely, so this one makes sure each built verb's
 * answer, and not only its refusals, is compared with upstream's.
 */
export const FLOW: readonly string[] = [
  'found',
  'authority-id',
  'network',
  'admin',
  'create-election',
  'elections',
  'ballot-submit',
  'election',
];

function flowScript(built: readonly string[]): Step[] {
  const steps: Step[] = [{ kind: 'start', label: 'officer' }];
  for (const verb of FLOW)
    if (built.includes(verb))
      steps.push({
        kind: 'call',
        label: 'officer',
        role: 'officer',
        verb,
        flags: VERB_FLAGS[verb]?.[0] ?? [],
      });
  steps.push({ kind: 'call', label: 'officer', role: 'officer', verb: 'stop', flags: [] });
  // Every role answers its common verbs.
  for (const label of ['kh-a', 'v1'] as const) {
    const role = PEERS[label];
    steps.push({ kind: 'start', label });
    steps.push({ kind: 'call', label, role, verb: 'readback', flags: [] });
    steps.push({ kind: 'call', label, role, verb: 'stop', flags: [] });
  }
  return steps;
}

/** The rows upstream serves that vt has not built: never drawn. */
const TODO: ReadonlySet<string> = new Set(
  verbRows()
    .filter((r) => r.status === 'todo')
    .map((r) => `${r.role} ${r.verb}`),
);

/** Seed 0 is the happy path (`FLOW`); every other seed draws a script. */
export function makeScript(seed: number, built: readonly string[], calls = 24): Step[] {
  if (seed === 0) return flowScript(built);
  const r = mulberry32(seed);
  const steps: Step[] = LABELS.map((label) => ({ kind: 'start', label }));
  const running = new Set<Label>(LABELS);
  const pool = verbPool(built);
  for (let i = 0; i < calls; i++) {
    let label = gen.pick(LABELS)(r);
    if (!running.has(label) && r() < 0.5) {
      steps.push({ kind: 'start', label });
      running.add(label);
      continue;
    }
    const verb = gen.pick(pool)(r);
    // A verb with its own flags goes to its role's peer three times in four, so its answers come
    // up and not only its refusals. Only the officer has such verbs yet.
    const aimed = VERB_FLAGS[verb] !== undefined && r() < 0.75;
    if (aimed) label = 'officer';
    const role = aimed ? PEERS[label] : r() < 0.85 ? PEERS[label] : gen.pick(ROLE_LIST)(r);
    // A built verb's name that upstream also serves for a role vt has not built it for yet would
    // compare an answer with a missing verb; such a call waits until that row is built.
    if (TODO.has(`${role} ${verb}`)) {
      i--;
      continue;
    }
    // A stop is rarer than a read, so most calls find their peer up.
    if (verb === 'stop' && r() < 0.6) {
      i--;
      continue;
    }
    const own = VERB_FLAGS[verb];
    const flags = own && r() < 0.6 ? gen.pick(own)(r) : gen.pick(FLAGS)(r);
    steps.push({ kind: 'call', label, role, verb, flags });
    if (verb === 'stop' && role === PEERS[label] && NO_ARGS.has(flags.join(' ')))
      running.delete(label);
  }
  for (const label of LABELS)
    if (running.has(label))
      steps.push({ kind: 'call', label, role: PEERS[label], verb: 'stop', flags: [] });
  return steps;
}
