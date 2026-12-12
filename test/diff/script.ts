/**
 * Seeded scripts for the differential runner (ADR-0009): start three peers, one per role, then
 * draw calls from small sets so the interesting cases come up often: the wrong role, an unknown or
 * malformed verb, bad flags, `--json`, a stop, a call to a stopped peer, and a restart. Every
 * running peer is stopped at the end. A verb that takes arguments draws its own well-formed ones
 * more often than not: a script names an approval token file, the network a peer founded last,
 * the id prefix its officer answered last and the election it created last as `$token`, `$net`,
 * `$me8` and `$election`, which each side makes at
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
/** The network the officer founded, named by a peer that has not founded one (a joining keyholder). */
export const OFFICER_NET = '$net@officer';
/** A flag value each side makes: the id of the election the peer created last. */
export const ELECTION = '$election';
/** A flag value each side makes: the id of the ballot the peer submitted last. */
export const BALLOT = '$ballot';
/** The ballot id a call names before its peer has submitted one. */
export const NO_BALLOT = 'ballot-0';
/** A flag value each side makes: a 0600 revision file for `revise-election` (`REVISION_FILE`). */
export const REVISION = '$revision-file';
/** What the revision file holds: two fields laid over the current revision. */
/** A flag value each side makes: a 0600 file of one relay address (`RELAYS_FILE`). */
export const RELAYS = '$relays-file';
export const RELAYS_FILE =
  '/dns4/relay.example/tcp/4001/p2p/12D3KooWDpJ7As7BWAwRMfu1VU2WCqNjvq387JEYKDBj4kx6nXTN\n';
export const REVISION_FILE = `${JSON.stringify({ tags: ['revised'], instructions: '# revised' })}\n`;
/** The election id a call names before its peer has created one. */
export const NO_ELECTION = 'election-0';
/** A flag value each side makes: the 8-character id `authority-id` answered last. */
export const AUTHORITY = '$authority';
/**
 * A flag value each side makes: the path of a file named `name` in a private `secrets` directory
 * of that side's own (0700, outside the repository), where `mint` writes and `join` reads.
 */
export const SECRET_PREFIX = '$secret/';
/** A flag value naming a seat share the officer's `invite-keyholder` wrote in its peer's `secrets/`. */
export const SHARE_PREFIX = '$share/';
export const share = (name: string): string => `${SHARE_PREFIX}${name}`;
export const secret = (name: string): string => `${SECRET_PREFIX}${name}`;
/** The authority a call names before its peer has read one: well formed, and no authority's. */
export const NO_AUTHORITY = '0'.repeat(8);
/** The network hash a call names before its peer has founded one. */
export const NO_NET = '0'.repeat(32);
/** A flag value each side makes: the 8-character id prefix its peer's officer answered last. */
export const ME8 = '$me8';
/** The id prefix a call names before its peer has answered one. */
export const NO_ME8 = '0'.repeat(8);
/** An officer's election, and a policy write on it with its token and confirmation. */
const IN_ELECTION = ['--network', NET, '--election', ELECTION];
const WRITE = [...IN_ELECTION, '--token-file', TOKEN, '--confirm'];
/** An officer's network and its primary authority, as the intake verbs name them. */
const AT_AUTHORITY = ['--network', NET, '--authority', AUTHORITY];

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
  // A delay is 0, so the change is current at once, or the full 300 s, so it is pending until the
  // run ends: a delay between the two would make an answer depend on how long the run took.
  'propose-admin': [
    ['--network', NET, '--threshold', 'rad=1', '--delay-ms', '0', '--token-file', TOKEN],
    [
      '--network',
      NET,
      '--edit',
      ME8,
      '--title',
      'Clerk',
      '--scopes',
      'rad,rn',
      '--delay-ms',
      '0',
      '--token-file',
      TOKEN,
    ],
    ['--network', NET, '--threshold', 'rad=1', '--token-file', TOKEN],
    ['--network', NET, '--threshold', 'rad=1,rn=1', '--delay-ms', '300000', '--token-file', TOKEN],
    ['--network', NET, '--remove', ME8, '--token-file', TOKEN],
    ['--network', NET, '--threshold', 'rad=2', '--token-file', TOKEN],
    ['--network', NET, '--add', NO_ME8, '--title', 'Clerk', '--token-file', TOKEN],
    ['--network', NET, '--edit', ME8, '--token-file', TOKEN],
    ['--network', NET, '--threshold', 'rad=1', '--delay-ms', '300001', '--token-file', TOKEN],
    ['--network', NET, '--threshold', 'rad=1'],
    ['--network', NET, '--threshold', 'rad=1', '--approval-token', 'abc'],
  ],
  'cancel-admin-change': [
    ['--network', NET, '--token-file', TOKEN],
    ['--network', NET, '--token-file', TOKEN],
    ['--network', NET],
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
  'registration-policy': [
    [...IN_ELECTION],
    [...IN_ELECTION, '--json'],
    ['--network', NET],
    ['--network', NET, '--election', 'election-1'],
  ],
  'set-registration-field': [
    [...WRITE, '--field', 'district', '--tier', 'selective', '--requirement', 'optional'],
    [...WRITE, '--field', 'FirstName', '--tier', 'private', '--requirement', 'optional'],
    [
      ...IN_ELECTION,
      '--token-file',
      TOKEN,
      '--field',
      'x',
      '--tier',
      'public',
      '--requirement',
      'required',
    ],
    [...WRITE, '--field', '9x', '--tier', 'public', '--requirement', 'required'],
    [...WRITE, '--field', 'x', '--tier', 'secret', '--requirement', 'required'],
  ],
  'remove-registration-field': [
    [...WRITE, '--field', 'DOB'],
    [...WRITE, '--field', 'nope'],
  ],
  'use-default-registration-fields': [[...WRITE], [...IN_ELECTION, '--confirm']],
  'set-disclosure-policy': [
    [...WRITE, '--field', 'district', '--audience', 'everyone'],
    [...WRITE, '--field', 'Ghost', '--audience', 'district'],
    [...WRITE, '--field', 'x', '--audience', 'nobody'],
  ],
  'remove-disclosure-policy': [
    [...WRITE, '--field', 'GHOST'],
    [...WRITE, '--field', 'nope'],
  ],
  'set-attestation-policy': [
    [...WRITE, '--required', 'false'],
    [...WRITE, '--required', 'yes'],
  ],
  'remove-attestation-policy': [[...WRITE], [...WRITE, '--confirm', 'yes']],
  'bridge-config': [
    [...AT_AUTHORITY],
    [...AT_AUTHORITY, '--json'],
    ['--network', NET],
    ['--network', NET, '--authority', 'abcdef12'],
  ],
  'set-bridge-url': [
    [...AT_AUTHORITY, '--url', 'https://bridge.example/api', '--token-file', TOKEN],
    [...AT_AUTHORITY, '--url', ' https://b2.example/x ', '--token-file', TOKEN],
    [...AT_AUTHORITY, '--url', 'http://x.example', '--token-file', TOKEN],
    [
      ...AT_AUTHORITY,
      '--url',
      'https://b3.example',
      '--expected-revision',
      '7',
      '--token-file',
      TOKEN,
    ],
  ],
  'enable-intake': [
    [...AT_AUTHORITY, '--token-file', TOKEN],
    [...AT_AUTHORITY],
    ['--network', NET, '--token-file', TOKEN],
  ],
  mint: [
    ['--network-hash', NET, '--code-file', secret('code'), '--fingerprint-file', secret('fp')],
    ['--network-hash', NET],
    ['--network-hash', NET, '--code-file', 'rel/code', '--fingerprint-file', secret('fp')],
    ['--network-hash', NET, '--code-file', secret('code'), '--fingerprint-file', secret('code')],
    [
      '--network-hash',
      'f'.repeat(32),
      '--code-file',
      secret('c2'),
      '--fingerprint-file',
      secret('f2'),
    ],
    ['--network-hash', 'nope', '--code-file', secret('c3'), '--fingerprint-file', secret('f3')],
  ],
  'renew-intake-key': [
    [...AT_AUTHORITY, '--token-file', TOKEN],
    ['--network', NET, '--token-file', TOKEN],
    [...AT_AUTHORITY],
  ],
  'propose-network-revision': [
    ['--network', NET, '--name', 'Hill Town'],
    ['--network', NET, '--relays-file', RELAYS, '--tsa-count', '0'],
    ['--network', NET, '--election-type', 'a', '--image-url', 'https://example.org/a.png'],
    ['--network', NET],
    ['--network', NET, '--name', '<x>'],
    ['--network', NET, '--election-type', 'x'],
    ['--network', NET, '--tsa', 'not a url'],
    ['--network', NET, '--relays-file', 'rel/relays'],
  ],
  'cancel-network-revision': [
    ['--network', NET],
    ['--network', 'bad'],
  ],
  'resend-network-revision': [
    ['--network', NET],
    ['--network', 'bad'],
  ],
  'apply-network-revision': [
    ['--network', NET, '--token-file', TOKEN],
    ['--network', NET],
  ],
  'revise-user': [
    ['--network', NET, '--name', 'Asha K', '--token-file', TOKEN],
    ['--network', NET, '--name', '<x>', '--token-file', TOKEN],
    ['--network', NET, '--token-file', TOKEN],
    ['--network', NET, '--name', 'Asha K'],
  ],
  'invite-keyholder': [
    [...IN_ELECTION, '--token-file', TOKEN, '--name', 'kh-a'],
    [...IN_ELECTION, '--token-file', TOKEN, '--name', 'kh-b', '--expiry-hours', '168'],
    [...IN_ELECTION, '--token-file', TOKEN, '--name', 'kh-c', '--expiry-hours', '5'],
    [...IN_ELECTION, '--token-file', TOKEN, '--name', 'kh c', '--share-name', 'Bad'],
    [...IN_ELECTION, '--token-file', TOKEN, '--name', '-kh'],
    [...IN_ELECTION, '--token-file', TOKEN],
    ['--network', NET, '--election', 'election-1', '--token-file', TOKEN, '--name', 'kh-d'],
    [...IN_ELECTION, '--name', 'kh-e'],
  ],
  'keyholder-policy': [
    ['--network', NET, '--election', ELECTION],
    [
      '--network',
      NET,
      '--election',
      ELECTION,
      '--threshold',
      '2',
      '--keyholders',
      'kh-a,kh-b,kh-c',
    ],
    ['--check', '--keyholders', 'kh-a,kh-b', '--threshold', '2'],
    ['--check', '--keyholders', 'kh-a,KH-A', '--threshold', '2'],
    ['--network', NET, '--election', ELECTION, '--threshold', '5'],
    ['--network', NET, '--election', ELECTION, '--token-file', TOKEN],
    ['--network', NET],
  ],
  'revise-election': [
    ['--network', NET, '--election', ELECTION, '--revision-file', REVISION],
    ['--network', NET, '--election', ELECTION, '--revision-file', 'r.json'],
    ['--network', NET, '--election', ELECTION],
    ['--network', NET, '--election', 'election-1', '--revision-file', REVISION],
  ],
  'withdraw-ballot': [
    ['--network', NET, '--election', ELECTION, '--ballot', BALLOT],
    ['--network', NET, '--election', ELECTION, '--ballot', 'nope'],
    ['--network', NET, '--election', ELECTION, '--ballot', 'bad id'],
    ['--network', NET, '--election', ELECTION],
  ],
  'task-sign': [
    ['--network', NET, '--election', ELECTION, '--ballot', BALLOT, '--token-file', TOKEN],
    ['--network', NET, '--election', ELECTION, '--ballot', BALLOT, '--reject'],
    ['--network', NET, '--election', ELECTION, '--ballot', 'nope', '--token-file', TOKEN],
    [
      '--network',
      NET,
      '--election',
      ELECTION,
      '--ballot',
      BALLOT,
      '--reject',
      '--token-file',
      TOKEN,
    ],
    ['--network', NET, '--task', 'ballot-0123456789abcdef', '--token-file', TOKEN],
    ['--network', NET, '--task', 'bad', '--token-file', TOKEN],
    ['--network', NET, '--election', ELECTION, '--ballot', BALLOT, '--wait-ms', 'soon'],
    ['--network', NET, '--election', ELECTION, '--ballot', BALLOT],
  ],
  tasks: [
    ['--network', NET],
    ['--network', NET, '--json'],
    ['--network', NET, '--x', '1'],
  ],
  certifications: [
    ['--network', NET, '--election', ELECTION],
    ['--network', NET, '--election', 'election-1'],
    ['--network', NET],
  ],
};

/**
 * Scripts written out, beside the seeded ones, for answers a seeded script seldom reaches: each
 * founds a network, creates an election and works on it. The election's registration stays open
 * (the default lead), so neither side's speed changes an answer.
 */
export const FIXED: Readonly<Record<string, readonly Step[]>> = {
  'registration-policy': ((): Step[] => {
    const o = (verb: string, ...flags: string[]): Step => ({
      kind: 'call',
      label: 'officer',
      role: 'officer',
      verb,
      flags,
    });
    const field = (name: string, tier: string, requirement: string): Step =>
      o(
        'set-registration-field',
        ...WRITE,
        '--field',
        name,
        '--tier',
        tier,
        '--requirement',
        requirement,
      );
    const DEFAULTS = [
      'addressLine1',
      'addressLine2',
      'addressLine3',
      'dob',
      'email',
      'firstName',
      'lastName',
      'phone',
    ];
    return [
      { kind: 'start', label: 'officer' },
      o('found', '--name', 'River Town', '--token-file', TOKEN),
      o('registration-policy', ...IN_ELECTION),
      o('create-election', '--network', NET, '--token-file', TOKEN),
      o('network', '--network', NET),
      o('authority-id', '--network-hash', NET),
      o('elections', '--network', NET),
      o('ballot-submit', ...IN_ELECTION, '--token-file', TOKEN),
      o('election', ...IN_ELECTION),
      o('registration-policy', ...IN_ELECTION),
      o(
        'set-registration-field',
        ...IN_ELECTION,
        '--token-file',
        TOKEN,
        '--field',
        'district',
        '--tier',
        'selective',
        '--requirement',
        'optional',
      ),
      field('district', 'selective', 'optional'),
      o('registration-policy', ...IN_ELECTION),
      field('FirstName', 'private', 'optional'),
      o('set-disclosure-policy', ...WRITE, '--field', 'District', '--audience', 'district'),
      o('set-disclosure-policy', ...WRITE, '--field', 'district', '--audience', 'everyone'),
      o('set-disclosure-policy', ...WRITE, '--field', 'ghost', '--audience', 'everyone'),
      o('registration-policy', ...IN_ELECTION, '--json'),
      o('remove-disclosure-policy', ...WRITE, '--field', 'nope'),
      o('remove-disclosure-policy', ...WRITE, '--field', 'GHOST'),
      o('set-attestation-policy', ...WRITE, '--required', 'false'),
      o('set-attestation-policy', ...WRITE, '--required', 'true'),
      o('remove-attestation-policy', ...WRITE),
      o('remove-attestation-policy', ...WRITE),
      o('registration-policy', ...IN_ELECTION),
      o('use-default-registration-fields', ...WRITE),
      o(
        'set-registration-field',
        ...WRITE,
        '--field',
        'x',
        '--tier',
        'public',
        '--requirement',
        'required',
        '--token-file',
        'rel/token',
      ),
      o('remove-registration-field', ...WRITE, '--field', 'DOB'),
      o('remove-registration-field', ...WRITE, '--field', 'dob'),
      ...['FirstName', 'district', ...DEFAULTS.filter((f) => f !== 'dob' && f !== 'firstName')].map(
        (f) => o('remove-registration-field', ...WRITE, '--field', f.toUpperCase()),
      ),
      o('registration-policy', ...IN_ELECTION),
      o('use-default-registration-fields', ...WRITE),
      o('registration-policy', ...IN_ELECTION),
      { kind: 'call', label: 'officer', role: 'officer', verb: 'stop', flags: [] },
    ];
  })(),
  intake: ((): Step[] => {
    const o = (verb: string, ...flags: string[]): Step => ({
      kind: 'call',
      label: 'officer',
      role: 'officer',
      verb,
      flags,
    });
    const T = ['--token-file', TOKEN];
    return [
      { kind: 'start', label: 'officer' },
      o('bridge-config', ...AT_AUTHORITY),
      o('set-bridge-url', ...AT_AUTHORITY, '--url', 'https://bridge.example/api', ...T),
      o('enable-intake', ...AT_AUTHORITY, ...T),
      o('renew-intake-key', ...T),
      o('found', '--name', 'River Town', ...T),
      o('renew-intake-key', ...T),
      o('renew-intake-key', '--network', NET, ...T),
      o('bridge-config', ...AT_AUTHORITY),
      o('authority-id', '--network-hash', NET),
      o('bridge-config', ...AT_AUTHORITY),
      o('bridge-config', '--network', NET, '--authority', 'abcdef12'),
      o('set-bridge-url', ...AT_AUTHORITY, '--url', 'https://bridge.example/api'),
      o(
        'set-bridge-url',
        ...AT_AUTHORITY,
        '--url',
        'https://bridge.example/api',
        ...T,
        '--expected-revision',
        '5',
      ),
      o('set-bridge-url', ...AT_AUTHORITY, '--url', 'https://bridge.example/api', ...T),
      o('set-bridge-url', ...AT_AUTHORITY, '--url', 'https://bridge.example/api', ...T),
      o(
        'set-bridge-url',
        ...AT_AUTHORITY,
        '--url',
        '  https://b2.example/x  ',
        ...T,
        '--expected-revision',
        '1',
      ),
      o('set-bridge-url', ...AT_AUTHORITY, '--url', 'https://10.0.0.1/x', ...T),
      o(
        'set-bridge-url',
        ...AT_AUTHORITY,
        '--url',
        'https://b3.example',
        '--token-file',
        '/nonexistent',
      ),
      o('bridge-config', ...AT_AUTHORITY, '--json'),
      o('renew-intake-key', ...AT_AUTHORITY, ...T),
      o('enable-intake', ...AT_AUTHORITY, '--token-file', '/nonexistent'),
      o('enable-intake', ...AT_AUTHORITY, ...T),
      o('enable-intake', ...AT_AUTHORITY, ...T),
      o('renew-intake-key', ...AT_AUTHORITY, ...T),
      o('renew-intake-key', ...AT_AUTHORITY, '--token-file', '/nonexistent'),
      { kind: 'call', label: 'officer', role: 'officer', verb: 'stop', flags: [] },
    ];
  })(),
  join: (() => {
    const o = (verb: string, ...flags: string[]): Step => ({
      kind: 'call',
      label: 'officer',
      role: 'officer',
      verb,
      flags,
    });
    const v = (verb: string, ...flags: string[]): Step => ({
      kind: 'call',
      label: 'v1',
      role: 'voter',
      verb,
      flags,
    });
    const code = secret('join-code');
    const fp = secret('join-fp');
    const mint = ['--network-hash', NET, '--code-file', code, '--fingerprint-file', fp];
    return [
      { kind: 'start', label: 'officer' },
      o('mint', ...mint),
      o('found', '--name', 'River Town', '--token-file', TOKEN),
      o('mint', '--network-hash', NET, '--code-file', code, '--fingerprint-file', code),
      o('mint', ...mint),
      o('mint', ...mint),
      o('mint', ...mint, '--x', '1'),
      { kind: 'start', label: 'v1' },
      v('join'),
      v('join', '--code-file', 'rel/code'),
      v('join', '--code-file', secret('missing')),
      v('join', '--code-file', fp),
      v('join', '--code-file', code, '--expect-fingerprint-file', code),
      v('join', '--code-file', code, '--args-json', '{"timeoutMs":"5"}'),
      v('join', '--code-file', code, '--x', '1'),
      v('join', '--code-file', code, '--expect-fingerprint-file', fp),
      v('join', '--code-file', code, '--expect-fingerprint-file', fp, '--token-file', TOKEN),
      v('join', '--code-file', code),
      // The network has no election yet.
      v('election', '--network', NET),
      v('timeline', '--network', NET),
      v('keyholders', '--network', NET),
      v('readback'),
      o('stop'),
      v('stop'),
    ];
  })(),
  'voter-reads': (() => {
    const o = (verb: string, ...flags: string[]): Step => ({
      kind: 'call',
      label: 'officer',
      role: 'officer',
      verb,
      flags,
    });
    const v = (verb: string, ...flags: string[]): Step => ({
      kind: 'call',
      label: 'v1',
      role: 'voter',
      verb,
      flags,
    });
    const code = secret('reads-code');
    const n = ['--network', NET];
    return [
      { kind: 'start', label: 'officer' },
      o('found', '--name', 'River Town', '--token-file', TOKEN),
      o('create-election', '--network', NET, '--token-file', TOKEN),
      o(
        'mint',
        '--network-hash',
        NET,
        '--code-file',
        code,
        '--fingerprint-file',
        secret('reads-fp'),
      ),
      { kind: 'start', label: 'v1' },
      v('forget-networks'),
      v('election', ...n),
      v('timeline', ...n),
      v('keyholders', ...n),
      v('registration-fields', ...n, '--election', 'election-1'),
      v('join', '--code-file', code, '--token-file', TOKEN),
      v('election'),
      v('election', '--network', 'bad'),
      v('election', ...n, '--x', '1'),
      v('election', ...n),
      v('timeline', ...n),
      v('timeline', ...n, '--election', ELECTION),
      v('keyholders', ...n),
      v('keyholders', ...n, '--election', ELECTION),
      v('registration-fields', ...n),
      v('registration-fields', ...n, '--election', ELECTION),
      v('registration-fields', ...n, '--election', 'election-1'),
      v('registration-fields', ...n, '--election', 'bad id'),
      v('forget-networks', '--x', '1'),
      v('forget-networks'),
      v('election', ...n),
      v('readback'),
      o('stop'),
      v('stop'),
    ];
  })(),
  'authority-join': (() => {
    const o = (verb: string, ...flags: string[]): Step => ({
      kind: 'call',
      label: 'officer',
      role: 'officer',
      verb,
      flags,
    });
    const k = (verb: string, ...flags: string[]): Step => ({
      kind: 'call',
      label: 'kh-a',
      role: 'keyholder',
      verb,
      flags,
    });
    const code = secret('kh-code');
    const fp = secret('kh-fp');
    const join = [
      '--code-file',
      code,
      '--expect-fingerprint-file',
      fp,
      '--network-hash',
      OFFICER_NET,
    ];
    return [
      { kind: 'start', label: 'officer' },
      o('found', '--name', 'River Town', '--token-file', TOKEN),
      o('mint', '--network-hash', NET, '--code-file', code, '--fingerprint-file', fp),
      o('join', ...join, '--expect-name', 'River Town'),
      o('join', ...join, '--expect-name', 'River Town', '--token-file', TOKEN),
      o('join', ...join),
      o('create-election', '--network', NET, '--token-file', TOKEN),
      o('invite-keyholder', ...IN_ELECTION, '--token-file', TOKEN, '--name', 'kh-a'),
      o('invite-keyholder', ...IN_ELECTION, '--token-file', TOKEN, '--name', 'kh-b'),
      { kind: 'start', label: 'kh-a' },
      k('accept', '--network', OFFICER_NET, '--share-file', share('seat-kh-a')),
      k('join', ...join),
      k('join', ...join, '--expect-name', 'River Town', '--code', 'x'),
      k('join', ...join, '--expect-name', 'River Town', '--x', '1'),
      k('join', ...join, '--expect-name', 'River Town', '--args-json', '{"timeoutMs":"5"}'),
      k('join', ...join, '--expect-name', 'Other Town', '--token-file', TOKEN),
      k('join', ...join, '--expect-name', 'River Town'),
      k('join', ...join, '--expect-name', 'River Town', '--token-file', TOKEN),
      k('join', ...join, '--expect-name', 'River Town', '--token-file', TOKEN),
      k('accept', '--network', OFFICER_NET),
      k('accept', '--network', OFFICER_NET, '--share-file', 'rel/share'),
      k('accept', '--network', OFFICER_NET, '--share-file', share('seat-none')),
      k('accept', '--network', OFFICER_NET, '--share-file', share('seat-kh-a'), '--share', 'x'),
      k('decline', '--network', OFFICER_NET, '--share-file', share('seat-kh-b')),
      k('decline', '--network', OFFICER_NET, '--share-file', share('seat-kh-b')),
      k(
        'accept',
        '--network',
        OFFICER_NET,
        '--share-file',
        share('seat-kh-b'),
        '--token-file',
        TOKEN,
      ),
      k('accept', '--network', OFFICER_NET, '--share-file', share('seat-kh-a')),
      k(
        'accept',
        '--network',
        OFFICER_NET,
        '--share-file',
        share('seat-kh-a'),
        '--token-file',
        TOKEN,
      ),
      k(
        'accept',
        '--network',
        OFFICER_NET,
        '--share-file',
        share('seat-kh-a'),
        '--token-file',
        TOKEN,
      ),
      k('readback'),
      o('stop'),
      k('stop'),
    ];
  })(),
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
 * Seed 7 (`TOUR_SEED`) is a tour, not a draw: the officer founds a network and walks an
 * administration change through each of its states in turn, so every answer of the stateful verbs is compared on every
 * run, which random draws reach only by luck. A change is proposed and seen pending, a second is
 * refused while it is, it is cancelled and a second cancel refused, then two changes take effect at
 * once and a third would leave nobody able to revise the administration.
 */
function tour(built: readonly string[]): Step[] {
  const net = ['--network', NET];
  const token = ['--token-file', TOKEN];
  const calls: [string, string[]][] = [
    ['found', ['--name', 'River Town', ...token]],
    ['admin', net],
    ['propose-admin', [...net, '--threshold', 'rad=1', ...token]],
    ['admin', net],
    ['propose-admin', [...net, '--threshold', 'rad=1', '--delay-ms', '0', ...token]],
    ['cancel-admin-change', [...net, ...token]],
    ['admin', net],
    ['cancel-admin-change', [...net, ...token]],
    [
      'propose-admin',
      [
        ...net,
        '--edit',
        ME8,
        '--title',
        'Clerk',
        '--scopes',
        'rad,rn',
        '--delay-ms',
        '0',
        ...token,
      ],
    ],
    ['admin', net],
    ['propose-admin', [...net, '--threshold', 'rad=1,rn=1', '--delay-ms', '0', ...token]],
    ['propose-admin', [...net, '--remove', ME8, ...token]],
    ['admin', net],
    ['readback', []],
  ];
  return [
    ...LABELS.map((label): Step => ({ kind: 'start', label })),
    ...calls
      .filter(([verb]) => built.includes(verb))
      .map(([verb, flags]): Step => ({
        kind: 'call',
        label: 'officer',
        role: 'officer',
        verb,
        flags,
      })),
    ...LABELS.map((label): Step => ({
      kind: 'call',
      label,
      role: PEERS[label],
      verb: 'stop',
      flags: [],
    })),
  ];
}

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
  'certifications',
  'keyholder-policy',
  'revise-election',
  'elections',
  'withdraw-ballot',
  'election',
  'ballot-submit',
  'tasks',
  'task-sign',
  'election',
  'invite-keyholder',
  'keyholder-policy',
  'propose-network-revision',
  'network',
  'resend-network-revision',
  'cancel-network-revision',
  'propose-network-revision',
  'apply-network-revision',
  'network',
  'revise-user',
  'admin',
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
  steps.push({ kind: 'call', label: 'officer', role: 'officer', verb: 'readback', flags: [] });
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

/** Seed 0 is the happy path (`FLOW`), seed 7 the administration tour; every other seed draws. */
export const TOUR_SEED = 7;

export function makeScript(seed: number, built: readonly string[], calls = 24): Step[] {
  if (seed === 0) return flowScript(built);
  if (seed === TOUR_SEED) return tour(built);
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
