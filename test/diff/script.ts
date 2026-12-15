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

import { createHash } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';

import { gen, mulberry32 } from '@cosys/meta';

import type { Role } from '../../src/ctl/protocol';
import { verbRows } from '../support/catalogue';
import { BRIDGE } from './bridge';

export const PEERS = {
  officer: 'officer',
  'kh-a': 'keyholder',
  v1: 'voter',
  /** Two more voters, for the written-out scripts only: a pool needs three. */
  v2: 'voter',
  v3: 'voter',
  /** A second keyholder, for the written-out scripts only: drawn scripts run the first three. */
  'kh-b': 'keyholder',
  /** A second officer, for the written-out scripts only. */
  'officer-b': 'officer',
} as const satisfies Record<string, Role>;
export type Label = keyof typeof PEERS;
const LABELS: readonly Label[] = ['officer', 'kh-a', 'v1'];
const ROLE_LIST: Role[] = ['officer', 'keyholder', 'voter'];

export type Step =
  | {
      readonly kind: 'start';
      readonly label: Label;
      /** Test-posture start flags, such as the officer's `--accept-token-attestations`. */
      readonly flags?: readonly string[];
    }
  | {
      /** Waits, as a person would, for an election's clock: no daemon is asked anything. */
      readonly kind: 'pause';
      readonly label: Label;
      readonly ms: number;
      /** Counts `ms` from the start of this earlier step instead of from now: an election's clock. */
      readonly since?: number;
    }
  | {
      readonly kind: 'call';
      readonly label: Label;
      readonly role: Role;
      readonly verb: string;
      readonly flags: readonly string[];
      /** Consecutive calls of one group run at the same time, as voters pooling together do. */
      readonly group?: string;
    };

/** The calls of the group that starts at `at`: it and every call after it with the same group. */export function groupAt(script: readonly Step[], at: number): Extract<Step, { kind: 'call' }>[] {
  const first = script[at];
  if (first?.kind !== 'call' || first.group === undefined) return [];
  const group = [first];
  for (let next = script[at + 1]; next?.kind === 'call' && next.group === first.group;) {
    group.push(next);
    next = script[at + group.length];
  }
  return group;
}

/**
 * A script's identity: SHA-256, first 16 hex, over its steps in canonical form. The recording names
 * it beside each run, so a transcript proves which argument lists its answers belong to, whether or
 * not the generator would draw them again today (ADR-0009, 2026-12-15).
 */
export function scriptHash(script: readonly Step[]): string {
  const canonical = script.map((s) =>
    s.kind === 'start'
      ? ['start', s.label, s.flags ?? []]
      : s.kind === 'pause'
        ? ['pause', s.label, s.ms, s.since ?? null]
        : ['call', s.label, s.role, s.verb, s.flags, s.group ?? null],
  );
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex').slice(0, 16);
}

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
/** The election the officer made, named by another peer. */
export const OFFICER_ELECTION = '$election@officer';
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
/** The id of the first request the label's latest `registrations` read listed. */
export const REQUEST = '$request';
/** The first pending request a `registrations` listing showed: the next voter to approve. */
export const PENDING_REQUEST = '$request-pending';
export const NO_REQUEST = '00000000-0000-4000-8000-000000000000';
/** The id of the first registrant the label's latest `registrants` read listed. */
export const REGISTRANT = '$registrant';
export const NO_REGISTRANT = '00000000-0000-4000-8000-00000000000r';
/** The device tail (`deviceKey8`) of the first device the label's latest `associations` read listed. */
export const DEVICE = '$device';
export const NO_DEVICE = 'nodevice';
/** The nonce of the first challenge the label's latest `attestation-challenges` read listed. */
export const NONCE = '$nonce';
/** The request id of the first pending re-association the label's latest `reassociations` listed. */
export const REASSOCIATION = '$reassociation';
export const NO_REASSOCIATION = '00000000-0000-4000-8000-0000000000ra';
export const NO_NONCE = 'no-such-nonce';
/** A flag value naming a seat share the officer's `invite-keyholder` wrote in its peer's `secrets/`. */
export const SHARE_PREFIX = '$share/';
export const share = (name: string): string => `${SHARE_PREFIX}${name}`;
export const secret = (name: string): string => `${SECRET_PREFIX}${name}`;
/**
 * A flag value each side makes: the path of a 0600 file in that side's `secrets` directory, written
 * with the text `PRIVATE_FILES` gives its name: a registrant's answers, or an officer's reason.
 */
export const PRIVATE_FILE_PREFIX = '$file/';
/** The authority peer `add-authority-peer` lists, the same on both sides. */
export const AUTHORITY_PEER_ID = '12D3KooWCosysVtAuthorityPeer0001';
/** Another device's cadre owner key, the same on both sides. */
// A real Ed25519 public key (seed 32 × 0x09): upstream's cadre removes only a key on the curve.
export const OWNER_KEY_TEXT = '_RckOFqgx1tk-3jNYC-h2ZH96_drE8WO1wLqyDXp9hg';
/** The last eight characters of that key: how `remove-owner` names it, the same on both sides. */
export const OWNER_KEY_TAIL = OWNER_KEY_TEXT.slice(-8);
const DEVICE_A = 'a'.repeat(64);
const DEVICE_B = `B${'b'.repeat(63)}`;
export const PRIVATE_FILES: Readonly<Record<string, string>> = {
  // An authority peer's id, as `add-authority-peer` reads it, and one too short to be one.
  'peer-id.txt': AUTHORITY_PEER_ID,
  'bad-peer-id.txt': 'short',
  // A cadre owner key, as `owner-key` writes one, and text that is not one.
  'owner-key.txt': OWNER_KEY_TEXT,
  'bad-owner-key.txt': 'not-a-key',
  // Every field the default form requires.
  'registrant-full.json': JSON.stringify({
    firstName: 'Asha',
    lastName: 'Rai',
    dob: '1990-01-01',
    email: 'asha@example.org',
    phone: '9800000000',
    addressLine1: 'Ward 4',
    addressLine2: '',
    addressLine3: '',
    party: '',
  }),
  // The required fields and a district, for a selectively disclosed tier.
  'registrant-district.json': JSON.stringify({
    firstName: 'Asha',
    lastName: 'Rai',
    dob: '1990-01-01',
    email: 'asha@example.org',
    phone: '9800000000',
    addressLine1: 'Ward 4',
    district: 'Ilam',
  }),
  // The two names only: the default form's other required fields are blank.
  'registrant-names.json': JSON.stringify({ firstName: 'Bimal', lastName: 'Thapa' }),
  'reason.txt': 'Duplicate of an earlier entry',
};
export const privateFile = (name: string): string => `${PRIVATE_FILE_PREFIX}${name}`;
/** Writes the file a `$file/<name>` flag names at `path`, once. */
export function writePrivateFile(path: string, name: string): string {
  const text = PRIVATE_FILES[name];
  if (text !== undefined && !existsSync(path))
    writeFileSync(path, `${text}\n`, { mode: 0o600, flag: 'wx' });
  return path;
}
/** The authority a call names before its peer has read one: well formed, and no authority's. */
export const NO_AUTHORITY = '0'.repeat(8);
/** The network hash a call names before its peer has founded one. */
export const NO_NET = '0'.repeat(32);
/** A flag value each side makes: the 8-character id prefix its peer's officer answered last. */
export const ME8 = '$me8';
/** The id prefix a call names before its peer has answered one. */
export const NO_ME8 = '0'.repeat(8);
/**
 * A flag value each side makes: the slot of the live officer invitation its peer's `invites` listed
 * first by name, then slot, so both sides name the same person's invitation.
 */
export const SLOT = '$slot';
/** The slot a call names before its peer has listed one. */
export const NO_SLOT = 'noslot00';
/** A flag value each side makes: the last 8 hex of the key its peer's `add-key` added last. */
export const ADDED_KEY = '$added-key';
/** The key tail a call names before its peer has added one. */
export const NO_KEY = '0'.repeat(8);
/** A flag value each side makes: the nonce of the newest browser its peer's `paired-browsers` listed. */
export const BROWSER = '$browser';
/** The nonce a call names before its peer has listed a browser. */
export const NO_BROWSER = 'NoBrowserPaired0';
/** A flag value each side makes: a new share file path in its `secrets` directory. */
export const NEW_SHARE = '$share+';
/** A flag value each side makes: the share file its peer wrote last, of those its calls named. */
export const SHARE = '$share';

/** An officer invitation's network, name and title. */
const invitee = (name: string): string[] => ['--network', NET, '--name', name, '--title', 'Clerk'];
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
  'invite-officer': [
    [...invitee('Asha Rai'), '--share-file', NEW_SHARE, '--token-file', TOKEN],
    [...invitee('Ben Ode'), '--scopes', 'rn,rad', '--share-file', NEW_SHARE, '--token-file', TOKEN],
    [...invitee('Asha Rai'), '--share-file', SHARE, '--token-file', TOKEN],
    [...invitee('Asha Rai'), '--share-file', 'rel.share', '--token-file', TOKEN],
    [...invitee('Asha Rai'), '--share-file', NEW_SHARE],
    [
      ...invitee('Asha Rai'),
      '--scopes',
      'rad,zz',
      '--share-file',
      NEW_SHARE,
      '--token-file',
      TOKEN,
    ],
  ],
  'accept-invite': [
    ['--network', NET, '--kind', 'officer', '--share-file', SHARE],
    ['--network', NET, '--kind', 'officer', '--share-file', SHARE, '--decline'],
    ['--network', NET, '--kind', 'authority', '--share-file', SHARE],
    ['--network', NET, '--kind', 'officer', '--share-file', 'rel'],
    ['--network', NET, '--kind', 'officer', '--share-file', SHARE, '--token-file', TOKEN],
  ],
  invites: [
    ['--network', NET],
    ['--network', NET],
    ['--network', 'abc'],
  ],
  'invite-authority': [
    ['--network', NET, '--name', 'Hill Town', '--share-file', NEW_SHARE, '--token-file', TOKEN],
    ['--network', NET, '--name', '!bad', '--share-file', NEW_SHARE, '--token-file', TOKEN],
    ['--network', NET, '--name', 'Hill Town', '--token-file', TOKEN],
    ['--network', NET, '--name', 'Hill Town', '--share-file', NEW_SHARE],
  ],
  authorities: [
    ['--network', NET],
    ['--network', NET, '--name', 'River'],
    ['--network', NET, '--name', '!'],
  ],
  'pin-authority': [
    ['--network', NET, '--authority', AUTHORITY],
    ['--network', NET, '--authority', 'zzzzzzzz'],
    ['--network', NET],
  ],
  'unpin-authority': [
    ['--network', NET, '--authority', AUTHORITY],
    ['--network', NET, '--authority', 'x'],
  ],
  'authority-peers': [
    ['--network', NET],
    ['--network', 'abc'],
  ],
  'add-authority-peer': [
    ['--network', NET, '--peer-id-file', '$file/peer-id.txt', '--token-file', TOKEN],
    ['--network', NET, '--peer-id-file', '$file/bad-peer-id.txt', '--token-file', TOKEN],
    ['--network', NET, '--peer-id-file', 'rel.txt', '--token-file', TOKEN],
  ],
  'remove-authority-peer': [
    ['--network', NET, '--authority-peer', AUTHORITY_PEER_ID.slice(-8), '--token-file', TOKEN],
    ['--network', NET, '--authority-peer', 'x', '--token-file', TOKEN],
  ],
  'served-authorities': [
    ['--network', NET],
    ['--network', NET, '--x', '1'],
  ],
  'serve-authority': [
    ['--network', NET, '--authority', AUTHORITY, '--token-file', TOKEN],
    ['--network', NET, '--authority', 'zzzzzzzz', '--token-file', TOKEN],
  ],
  'unserve-authority': [
    ['--network', NET, '--authority', AUTHORITY, '--token-file', TOKEN],
    ['--network', NET, '--token-file', TOKEN],
  ],
  'polling-devices': [['--network', NET]],
  'add-polling-device': [
    ['--network', NET, '--hash', DEVICE_A, '--label', 'Ward 4 desk', '--token-file', TOKEN],
    ['--network', NET, '--hash', 'abc', '--token-file', TOKEN],
    ['--network', NET, '--hash', DEVICE_B, '--label', '<b>', '--token-file', TOKEN],
  ],
  'remove-polling-device': [
    ['--network', NET, '--hash', DEVICE_A, '--token-file', TOKEN],
    ['--network', NET, '--hash', 'x', '--token-file', TOKEN],
  ],
  user: [
    ['--network', NET],
    ['--network', 'abc'],
  ],
  'add-key': [
    ['--network', NET, '--token-file', TOKEN],
    ['--network', NET, '--recovery', '--token-file', TOKEN],
    ['--network', NET, '--recovery', 'yes', '--token-file', TOKEN],
    ['--network', NET],
  ],
  'revoke-key': [
    ['--network', NET, '--key', ADDED_KEY, '--token-file', TOKEN],
    ['--network', NET, '--key', 'zz', '--token-file', TOKEN],
    ['--network', NET, '--key', NO_KEY, '--token-file', TOKEN],
  ],
  'dashboard-code': [
    ['--network-hash', NET, '--code-file', '$secret/dash.code', '--token-file', TOKEN],
    ['--network-hash', NET, '--code-file', '$secret/dash.code'],
    ['--network-hash', 'abc', '--code-file', '$secret/dash.code', '--token-file', TOKEN],
  ],
  'paired-browsers': [['--network', NET]],
  'revoke-browser': [
    ['--network', NET, '--nonce', BROWSER, '--token-file', TOKEN],
    ['--network', NET, '--nonce', '!', '--token-file', TOKEN],
    ['--network', NET, '--nonce', NO_BROWSER, '--token-file', TOKEN],
  ],
  'resend-invite': [
    ['--network', NET, '--slot', SLOT],
    ['--network', NET, '--slot', 'nosuchslot'],
    ['--network', NET],
    ['--network', NET, '--slot', SLOT, '--token-file', TOKEN],
  ],
  'cancel-invite': [
    ['--network', NET, '--slot', SLOT],
    ['--network', NET, '--slot', '!'],
    ['--network', NET, '--slot', 'nosuchslot'],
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
  'bridge-sync': [[...AT_AUTHORITY], [...AT_AUTHORITY, '--token-file', TOKEN]],
  eligibility: [
    ['--network', NET, '--token-file', TOKEN],
    ['--network', NET, '--choice-index', '3'],
  ],
  cast: [
    ['--network', NET, '--election', ELECTION, '--token-file', TOKEN],
    ['--network', NET, '--election', ELECTION, '--choice-index', '2'],
  ],
  receipt: [
    [
      '--network',
      NET,
      '--election',
      ELECTION,
      '--out-file',
      secret('receipt'),
      '--token-file',
      TOKEN,
    ],
    ['--network', NET, '--election', ELECTION, '--token-file', TOKEN],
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
    ['--network', NET, '--authority', AUTHORITY],
    ['--network', NET, '--authority', NO_ME8],
    ['--network', NET, '--authority', 'x'],
  ],
  certifications: [
    ['--network', NET, '--election', ELECTION],
    ['--network', NET, '--election', 'election-1'],
    ['--network', NET],
  ],
};

/**
 * The registration ceremony's first half, between an officer and a voter: the voter registers and
 * stages its association, the officer's sync imports both, and each side reads them back.
 */
const CEREMONY: Step[] = (() => {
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
  const code = secret('ceremony-code');
  const n = ['--network', NET];
  const t = ['--token-file', TOKEN];
  const at = ['--network', NET, '--authority', AUTHORITY];
  return [
    { kind: 'start', label: 'officer' },
    o('found', '--name', 'River Town', ...t),
    o('authority-id', '--network-hash', NET),
    o('create-election', ...n, ...t),
    o('enable-intake', ...at, ...t),
    o('mint', '--network-hash', NET, '--code-file', code, '--fingerprint-file', secret('cer-fp')),
    { kind: 'start', label: 'v1' },
    v('read-decision', ...n),
    v('join', '--code-file', code, ...t),
    v('election', ...n),
    v('read-decision', ...n),
    v('read-decision', ...n, '--wait-for', 'nope'),
    v('read-decision', ...n, '--wait-ms', 'x'),
    v('stage-association', ...n, ...t),
    v('register', ...n, '--election', ELECTION, ...t),
    v('register', ...n, '--registrant-file', 'relative.json', ...t),
    v(
      'register',
      ...n,
      '--registrant-file',
      privateFile('registrant-names.json'),
      '--election',
      ELECTION,
      ...t,
    ),
    v(
      'register',
      ...n,
      '--registrant-file',
      privateFile('registrant-full.json'),
      '--election',
      ELECTION,
    ),
    v(
      'register',
      ...n,
      '--registrant-file',
      privateFile('registrant-full.json'),
      '--election',
      ELECTION,
      ...t,
    ),
    v(
      'register',
      ...n,
      '--registrant-file',
      privateFile('registrant-full.json'),
      '--election',
      ELECTION,
      ...t,
    ),
    v('read-decision', ...n),
    o('registrations', ...at),
    o('association-requests', ...at),
    v('stage-association', ...n),
    v('stage-association', ...n, ...t),
    v('stage-association', ...n, ...t),
    v('read-decision', ...n),
    o('peer-sync', ...at),
    o('registrations', ...at),
    o('registrations', ...at, '--detail', 'true'),
    o('registrations', ...at, '--status', 'a'),
    o('registrations', ...at, '--status', 'x'),
    o('registrations', ...at, '--max', '0'),
    o('association-requests', ...at),
    o('association-requests', ...at, '--status', 'P'),
    o('peer-sync', ...at, ...t),
    o('peer-sync', '--network', NET),
    v('read-decision', ...n, '--wait-for', 'decided', '--wait-ms', '0'),
    o('stop'),
    v('stop'),
  ];
})();

/**
 * A device that passes: an officer that accepts token attestations (test posture) associates the
 * voter's device once it answers its challenge; the voter reads itself registered and writes its
 * registration code; the officer removes the association and the voter is no longer registered.
 */
const ASSOCIATED: Step[] = (() => {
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
  const code = secret('assoc-code');
  const n = ['--network', NET];
  const t = ['--token-file', TOKEN];
  const at = ['--network', NET, '--authority', AUTHORITY];
  const rg = ['--registrant', REGISTRANT];
  const full = ['--registrant-file', privateFile('registrant-full.json'), '--election', ELECTION];
  return [
    { kind: 'start', label: 'officer', flags: ['--accept-token-attestations'] },
    o('found', '--name', 'River Town', ...t),
    o('authority-id', '--network-hash', NET),
    o('create-election', ...n, ...t),
    o('enable-intake', ...at, ...t),
    o('mint', '--network-hash', NET, '--code-file', code, '--fingerprint-file', secret('as-fp')),
    { kind: 'start', label: 'v1' },
    v('join', '--code-file', code, ...t),
    v('election', ...n),
    v('read-decision', ...n),
    v('registration-code', ...n, ...t),
    v('registration-code', ...n, '--code-file', secret('rc0')),
    v('registration-code', ...n, '--code-file', secret('rc0'), ...t),
    v('register', ...n, ...full, ...t),
    v('stage-association', ...n, ...t),
    o('peer-sync', ...at, ...t),
    o('registrations', ...at),
    o('approve', ...at, '--request', REQUEST, '--checklist', 'id', ...t),
    o('peer-sync', ...at, ...t),
    v('answer-challenge', ...n, ...t, '--wait-ms', '5000'),
    v('read-decision', ...n),
    o('peer-sync', ...at, ...t),
    o('association-requests', ...at),
    o('registrations', ...at),
    o('attestation-challenges', ...at),
    o('registrants', ...at),
    o('associations', ...at, ...rg),
    v('read-decision', ...n),
    v('read-decision', ...n, '--wait-for', 'registered', '--wait-ms', '5000'),
    v('answer-challenge', ...n, ...t, '--wait-ms', '2000'),
    v('registration-code', ...n, '--code-file', secret('rc1'), ...t),
    v('registration-code', ...n, '--code-file', secret('rc1'), ...t),
    o('remove-association', ...at, ...rg, '--device', DEVICE),
    o('remove-association', ...at, ...rg, '--device', 'short', ...t),
    o('remove-association', ...at, '--device', DEVICE, ...t),
    o('remove-association', ...at, ...rg, '--device', 'abcdefgh', ...t),
    o('remove-association', ...at, ...rg, '--device', DEVICE, ...t),
    o('associations', ...at, ...rg),
    o('peer-sync', ...at, ...t),
    v('read-decision', ...n),
    v('registration-code', ...n, '--code-file', secret('rc2'), ...t),
    v('stage-association', ...n, ...t),
    o('stop'),
    v('stop'),
  ];
})();

/**
 * Re-association: a registered voter's device asks for its registration again, first with its
 * registration code (matched, approved, challenged, answered and accepted, superseding the old
 * association), then with its identity (ranked and rejected), with the refusals on the way.
 * The voter never reads `reassociation-status` between a request and the officer's import, where
 * vt's voter already holds its request (deviation X8).
 */
const REASSOCIATED: Step[] = (() => {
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
  const code = secret('reassoc-code');
  const n = ['--network', NET];
  const t = ['--token-file', TOKEN];
  const at = ['--network', NET, '--authority', AUTHORITY];
  const rg = ['--registrant', REGISTRANT];
  const rq = ['--request', REASSOCIATION];
  const full = privateFile('registrant-full.json');
  return [
    { kind: 'start', label: 'officer', flags: ['--accept-token-attestations'] },
    o('found', '--name', 'River Town', ...t),
    o('authority-id', '--network-hash', NET),
    o('create-election', ...n, ...t),
    o('enable-intake', ...at, ...t),
    o('mint', '--network-hash', NET, '--code-file', code, '--fingerprint-file', secret('ra-fp')),
    { kind: 'start', label: 'v1' },
    v('join', '--code-file', code, ...t),
    v('election', ...n),
    v('reassociation-status', ...n),
    v('device-retired', ...n),
    v('register', ...n, '--registrant-file', full, '--election', ELECTION, ...t),
    v('stage-association', ...n, ...t),
    o('peer-sync', ...at, ...t),
    o('registrations', ...at),
    o('approve', ...at, '--request', REQUEST, '--checklist', 'id', ...t),
    o('peer-sync', ...at, ...t),
    v('answer-challenge', ...n, ...t, '--wait-ms', '5000'),
    o('peer-sync', ...at, ...t),
    o('registrants', ...at),
    v('read-decision', ...n, '--wait-for', 'registered', '--wait-ms', '5000'),
    v('registration-code', ...n, '--code-file', secret('rc'), ...t),
    v('reassociate', ...n, ...t),
    v('reassociate', ...n, '--code-file', secret('rc'), '--identity-file', full, ...t),
    v('reassociate', ...n, '--code-file', secret('missing'), ...t),
    v('reassociate', ...n, '--code-file', 'rel/rc', ...t),
    v('reassociate-advance', ...n, '--request', 'short', ...t),
    v(
      'reassociate-advance',
      ...n,
      '--request',
      'abcdefgh-0000',
      '--args-json',
      '{"answered":"yes"}',
      ...t,
    ),
    o('reassociations', ...at),
    o('reassociation-review', ...at, ...rq),
    o('reassociation-review', ...at),
    v('reassociate', ...n, '--code-file', secret('rc'), ...t),
    o('peer-sync', ...at, ...t),
    o('reassociations', ...at),
    o('reassociation-review', ...at, ...rq),
    o('reassociation-review', ...at, ...rq, ...rg),
    o('approve-reassociation', ...at, ...rq),
    o('reject-reassociation', ...at, ...rq, ...rg, ...t),
    o('approve-reassociation', ...at, ...rq, ...t),
    o('approve-reassociation', ...at, ...rq, ...t),
    o('reassociations', ...at),
    o('association-requests', ...at),
    o('associations', ...at, ...rg),
    o('attestation-challenges', ...at),
    v('reassociation-status', ...n),
    v('reassociate-advance', ...n, ...rq, ...t),
    v('reassociate-advance', ...n, ...rq, '--answered', ...t),
    v('reassociation-status', ...n),
    v('device-retired', ...n),
    o('peer-sync', ...at, ...t),
    o('association-requests', ...at),
    o('associations', ...at, ...rg),
    o('attestation-challenges', ...at),
    v('reassociate-advance', ...n, ...rq, ...t),
    v('reassociation-status', ...n),
    v('read-decision', ...n),
    v('reassociate', ...n, '--identity-file', full, ...t),
    o('peer-sync', ...at, ...t),
    o('reassociations', ...at),
    o('reassociation-review', ...at, ...rq),
    o('reassociation-review', ...at, ...rq, ...rg),
    o('approve-reassociation', ...at, ...rq, ...t),
    o('reject-reassociation', ...at, ...rq, ...t),
    o('reject-reassociation', ...at, ...rq, ...t),
    o('reassociations', ...at),
    v('reassociate-advance', ...n, ...rq, ...t),
    v('reassociation-status', ...n),
    v('device-retired', ...n),
    o('stop'),
    v('stop'),
  ];
})();

/**
 * Selective disclosure: a registrant whose district is a selective answer, previewed for each
 * audience under the election's disclosure policy, with the refusals and an unknown registrant.
 */
const DISCLOSED: Step[] = (() => {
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
  const code = secret('dp-code');
  const n = ['--network', NET];
  const t = ['--token-file', TOKEN];
  const at = ['--network', NET, '--authority', AUTHORITY];
  const e = ['--network', NET, '--election', ELECTION];
  const preview = (...flags: string[]): Step => o('disclosure-preview', ...at, ...flags);
  const who = ['--registrant', REGISTRANT, '--election', ELECTION];
  return [
    { kind: 'start', label: 'officer', flags: ['--accept-token-attestations'] },
    o('found', '--name', 'River Town', ...t),
    o('authority-id', '--network-hash', NET),
    o('create-election', ...n, ...t),
    o('enable-intake', ...at, ...t),
    // The policy is set before the voter joins: vt's voter holds what it took at join.
    o(
      'set-registration-field',
      ...e,
      '--field',
      'district',
      '--tier',
      'selective',
      '--requirement',
      'optional',
      ...t,
      '--confirm',
    ),
    o(
      'set-disclosure-policy',
      ...e,
      '--field',
      'district',
      '--audience',
      'everyone',
      ...t,
      '--confirm',
    ),
    o('mint', '--network-hash', NET, '--code-file', code, '--fingerprint-file', secret('dp-fp')),
    { kind: 'start', label: 'v1' },
    v('join', '--code-file', code, ...t),
    v('election', ...n),
    v(
      'register',
      ...n,
      '--registrant-file',
      privateFile('registrant-district.json'),
      '--election',
      ELECTION,
      ...t,
    ),
    v('stage-association', ...n, ...t),
    o('peer-sync', ...at, ...t),
    o('registrations', ...at),
    o('approve', ...at, '--request', REQUEST, '--checklist', 'id', ...t),
    o('registrants', ...at),
    preview(),
    preview('--registrant', REGISTRANT),
    preview(...who),
    preview(...who, '--audience', 'nobody'),
    preview(...who, '--audience', 'district'),
    preview(...who, '--audience', 'district', '--out-file', secret('dp1')),
    preview(...who, '--audience', 'everyone', '--out-file', secret('dp2')),
    preview(...who, '--audience', 'everyone', '--out-file', secret('dp2')),
    preview(
      '--registrant',
      '00000000-0000-4000-8000-000000000000',
      '--election',
      ELECTION,
      '--audience',
      'everyone',
      '--out-file',
      secret('dp3'),
    ),
    preview(
      '--registrant',
      REGISTRANT,
      '--election',
      'election-9',
      '--audience',
      'everyone',
      '--out-file',
      secret('dp4'),
    ),
    preview(
      '--registrant',
      REGISTRANT,
      '--election',
      'bad id',
      '--audience',
      'everyone',
      '--out-file',
      secret('dp5'),
    ),
    o('stop'),
    v('stop'),
  ];
})();

/**
 * The registrant roster: an approved registrant listed and read, its tiers read into private
 * files, its device's challenge removed, and each lifecycle action taken on it.
 */
const ROSTER: Step[] = (() => {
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
  const code = secret('roster-code');
  const n = ['--network', NET];
  const t = ['--token-file', TOKEN];
  const at = ['--network', NET, '--authority', AUTHORITY];
  const rg = ['--registrant', REGISTRANT];
  const full = ['--registrant-file', privateFile('registrant-full.json'), '--election', ELECTION];
  const status = (...flags: string[]): Step => o('set-registrant-status', ...at, ...rg, ...flags);
  return [
    { kind: 'start', label: 'officer' },
    o('found', '--name', 'River Town', ...t),
    o('authority-id', '--network-hash', NET),
    o('create-election', ...n, ...t),
    o('enable-intake', ...at, ...t),
    o('mint', '--network-hash', NET, '--code-file', code, '--fingerprint-file', secret('ros-fp')),
    o('registrants', ...at),
    { kind: 'start', label: 'v1' },
    v('join', '--code-file', code, ...t),
    v('election', ...n),
    v('eligibility', ...n, ...t),
    v('eligibility', ...n),
    v('eligibility'),
    v('eligibility', ...n, '--token-file', '/nonexistent/token'),
    v('eligibility', ...n, ...t, '--choice-index', '1'),
    v('eligibility', ...n, ...t, '--choice-index', 'x'),
    v('eligibility', ...n, ...t, '--choice-index', '64'),
    v('eligibility', ...n, ...t, '--choice-index', '1', '--selections-file', '/x.json'),
    v('eligibility', ...n, ...t, '--selections-file', 'relative.json'),
    v('eligibility', ...n, ...t, '--selections-file', '/nonexistent/sel.json'),
    v('eligibility', ...n, ...t, '--x', '1'),
    v('register', ...n, ...full, ...t),
    v('stage-association', ...n, ...t),
    o('transparency-stats', ...n),
    o('peer-sync', ...at, ...t),
    o('registrations', ...at),
    o('transparency-stats', ...n),
    o('approve', ...at, '--request', REQUEST, '--checklist', 'id', ...t),
    o('transparency-stats', ...n),
    v('eligibility', ...n, ...t),
    o('transparency-stats'),
    o('transparency-stats', '--network', 'zz'),
    o('transparency-stats', ...at),
    o('network-stats', ...n),
    o('network-stats'),
    o('network-stats', ...n, '--x', '1'),
    o('access-history', ...at, ...rg),
    o('registrants', ...at),
    o('registrants', ...at, '--status', 'a'),
    o('registrants', ...at, '--status', 's'),
    o('registrants', ...at, '--status', 'x'),
    o('registrants', ...at, '--cursor', 'zzzz'),
    o('registrants', ...at, '--cursor', 'bad cursor'),
    o('registrant', ...at, ...rg),
    o('registrant', ...at),
    o('registrant', ...at, '--registrant', 'nope-nope-1'),
    o('registrant', ...at, ...rg, '--tier', 'public'),
    o('registrant', ...at, ...rg, '--tier', 'secret'),
    o('registrant', ...at, ...rg, '--tier', 'private'),
    o('registrant', ...at, ...rg, '--tier', 'private', '--out-file', secret('ros-private.json')),
    o('registrant', ...at, ...rg, '--tier', 'selective', '--out-file', secret('ros-sel.json')),
    o('registrant', ...at, ...rg, '--tier', 'public', '--out-file', secret('ros-x.json')),
    o('access-history', ...at, ...rg),
    o('access-history', ...at),
    o('access-history', ...at, '--registrant', 'nope-nope-1'),
    o('access-history', ...n, ...rg),
    o('associations', ...at, ...rg),
    o('associations', ...at),
    o('attestation-challenges', ...at),
    o('peer-sync', ...at, ...t),
    o('associations', ...at, ...rg),
    o('attestation-challenges', ...at),
    o('attestation-challenges', ...at, ...rg),
    o('attestation-challenges', ...at, '--registrant', 'nope-nope-1'),
    o('remove-attestation-challenge', ...at, '--nonce', NONCE),
    o('remove-attestation-challenge', ...at, '--nonce', 'x', ...t),
    o('remove-attestation-challenge', ...at, '--nonce', 'zzzzzzzzzz', ...t),
    o('remove-attestation-challenge', ...at, '--nonce', NONCE, ...t),
    o('attestation-challenges', ...at),
    status('--action', 'reinstate', ...t),
    status('--action', 'pause', ...t),
    status('--action', 'suspend'),
    status('--action', 'suspend', ...t),
    o('registrants', ...at, '--status', 's'),
    o('registrant', ...at, ...rg),
    status('--action', 'renew', ...t),
    status('--action', 'renew', '--expiration', 'soon', ...t),
    status('--action', 'renew', '--expiration', '2031-01-01', ...t),
    status('--action', 'reinstate', '--expiration', '2031-01-01', ...t),
    status('--action', 'reinstate', ...t),
    status('--action', 'revoke', ...t),
    o('set-registrant-status', ...at, '--registrant', 'nope-nope-1', '--action', 'revoke', ...t),
    o('registrant', ...at, ...rg),
    o('registrants', ...at),
    o('stop'),
    v('stop'),
  ];
})();

/**
 * The ceremony's second half: the officer approves one voter's request, challenges its device and
 * refuses the token attestation; a second attempt is refused, and each side reads what it sees.
 */
const DECISIONS: Step[] = (() => {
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
  const code = secret('decisions-code');
  const n = ['--network', NET];
  const t = ['--token-file', TOKEN];
  const at = ['--network', NET, '--authority', AUTHORITY];
  const rq = ['--request', REQUEST];
  const full = ['--registrant-file', privateFile('registrant-full.json'), '--election', ELECTION];
  const reason = ['--reason-file', privateFile('reason.txt')];
  return [
    { kind: 'start', label: 'officer' },
    o('found', '--name', 'River Town', ...t),
    o('authority-id', '--network-hash', NET),
    o('create-election', ...n, ...t),
    o('enable-intake', ...at, ...t),
    o('mint', '--network-hash', NET, '--code-file', code, '--fingerprint-file', secret('dec-fp')),
    { kind: 'start', label: 'v1' },
    v('join', '--code-file', code, ...t),
    v('election', ...n),
    v('register', ...n, ...full, ...t),
    v('stage-association', ...n, ...t),
    o('peer-sync', ...at, ...t),
    o('registrations', ...at),
    o('approve', ...at, ...rq, ...t),
    o('approve', ...at, ...rq, '--checklist', 'bogus', ...t),
    o('approve', ...at, ...rq, '--checklist', 'id,none', ...t),
    o('approve', ...at, '--checklist', 'id', ...t),
    o('approve', ...at, '--request', 'nope', '--checklist', 'id', ...t),
    o('approve', ...at, ...rq, '--checklist', 'id,roll'),
    o('approve', ...at, ...rq, '--checklist', 'roll,id,id', ...t),
    o('approve', ...at, ...rq, '--checklist', 'id', ...t),
    o('refuse', ...at, ...rq, '--checklist', 'none', ...reason, ...t),
    o('registrations', ...at, '--status', 'a'),
    o('association-requests', ...at),
    v('read-decision', ...n),
    v('read-decision', ...n, '--wait-for', 'challenge', '--wait-ms', '1000'),
    v('answer-challenge', ...n, ...t, '--wait-ms', '999'),
    v('answer-challenge', ...n, ...t, '--wait-ms', '1000'),
    o('peer-sync', ...at, ...t),
    o('association-requests', ...at),
    o('registrations', ...at),
    v('read-decision', ...n, '--wait-for', 'challenge', '--wait-ms', '5000'),
    v('answer-challenge', ...n, '--wait-ms', '5000'),
    v('answer-challenge', ...n, ...t, '--wait-ms', '5000'),
    v('answer-challenge', ...n, ...t, '--wait-ms', '5000'),
    v('stage-association', ...n, ...t),
    o('peer-sync', ...at, ...t),
    o('association-requests', ...at),
    o('association-requests', ...at, '--status', 'r'),
    o('peer-sync', ...at, ...t),
    v('read-decision', ...n),
    v('register', ...n, ...full, ...t),
    o('peer-sync', ...at, ...t),
    o('registrations', ...at, '--status', 'p'),
    o('refuse', ...at, '--request', 'nope', '--checklist', 'none', ...reason, ...t),
    o('refuse', ...at, ...rq, '--checklist', 'none', ...t),
    o('refuse', ...at, ...rq, '--checklist', 'none', '--reason-file', 'relative.txt', ...t),
    o('refuse', ...at, ...rq, '--checklist', 'none', ...reason),
    o('refuse', ...at, ...rq, '--checklist', 'none', ...reason, ...t),
    o('registrations', ...at),
    o('registrations', ...at, '--status', 'r'),
    o('transparency-stats', ...n),
    v('read-decision', ...n, '--wait-for', 'closed', '--wait-ms', '5000'),
    v('answer-challenge', ...n, ...t, '--wait-ms', '2000'),
    v('stage-association', ...n, ...t),
    o('stop'),
    v('stop'),
  ];
})();

/**
 * Scripts written out, beside the seeded ones, for answers a seeded script seldom reaches: each
 * founds a network, creates an election and works on it. The election's registration stays open
 * (the default lead), so neither side's speed changes an answer.
 */
/**
 * A vote (track 5): a voter registered on an election whose window opens 90 s after it is made
 * casts once the window is open, reads the vote back, and is refused a second cast.
 */
/**
 * Three voters pool their votes (track 5, `send`): two keyholders run the DKG, so the election has
 * its key; three voters register, cast once voting opens, and send together. A pool forms from the
 * three, the first voter writes the block and each signs its consent. A second send finds the vote
 * already in a block. The pause counts from `create-election`, whose lead upstream's DKG and three
 * ceremonies need. Voting closes a minute later; once the keyholders release, the officer tallies
 * and publishes, and every voter reads the same count of the pooled block.
 */
const POOLED: Step[] = (() => {
  const call = (
    label: Label,
    verb: string,
    ...flags: string[]
  ): Extract<Step, { kind: 'call' }> => ({
    kind: 'call',
    label,
    role: PEERS[label],
    verb,
    flags,
  });
  const o = (verb: string, ...flags: string[]): Step => call('officer', verb, ...flags);
  const t = ['--token-file', TOKEN];
  const n = ['--network', NET];
  const e = ['--election', ELECTION];
  const at = ['--network', NET, '--authority', AUTHORITY];
  const khAt = ['--network', OFFICER_NET, '--election', OFFICER_ELECTION];
  const kh = [...khAt, ...t, '--bound-ms', '1000'];
  // The release window opens a few minutes after voting closes, past the client's default timeout.
  const waiting = [...t, '--wait-ms', '420000', '--timeout-ms', '600000'];
  const khCode = secret('kh-code');
  const khFp = secret('kh-fp');
  const code = secret('vote-code');
  const send = [...n, ...e, ...t, '--probe-budget-ms', '5000', '--pool-quiet-ms', '1000'];
  const seat = (label: 'kh-a' | 'kh-b'): Step[] => [
    call(
      label,
      'join',
      '--code-file',
      khCode,
      '--expect-fingerprint-file',
      khFp,
      '--network-hash',
      OFFICER_NET,
      '--expect-name',
      'River Town',
      ...t,
    ),
    call(label, 'accept', '--network', OFFICER_NET, '--share-file', share(`seat-${label}`), ...t),
  ];
  const ceremony = (v: Label): Step[] => [
    call(v, 'join', '--code-file', code, ...t),
    call(v, 'election', ...n),
    call(v, 'register', ...n, '--registrant-file', privateFile('registrant-full.json'), ...e, ...t),
    call(v, 'stage-association', ...n, ...t),
    o('peer-sync', ...at, ...t),
    o('registrations', ...at),
    o('approve', ...at, '--request', PENDING_REQUEST, '--checklist', 'id', ...t),
    o('peer-sync', ...at, ...t),
    call(v, 'answer-challenge', ...n, ...t, '--wait-ms', '5000'),
    o('peer-sync', ...at, ...t),
    call(v, 'read-decision', ...n, '--wait-for', 'registered', '--wait-ms', '5000'),
  ];
  const voters: Label[] = ['v1', 'v2', 'v3'];
  return [
    { kind: 'start', label: 'officer', flags: ['--accept-token-attestations'] },
    o('found', '--name', 'River Town', ...t),
    o('authority-id', '--network-hash', NET),
    o('mint', '--network-hash', NET, '--code-file', khCode, '--fingerprint-file', khFp),
    // Step 4: the pause below counts from here.
    o('create-election', ...n, ...t, '--lead-ms', '300000', '--window-ms', '60000'),
    o('ballot-submit', ...n, ...e, ...t),
    o('task-sign', ...n, ...e, '--ballot', BALLOT, ...t),
    o('invite-keyholder', ...n, ...e, ...t, '--name', 'kh-a'),
    o('invite-keyholder', ...n, ...e, ...t, '--name', 'kh-b'),
    o('enable-intake', ...at, ...t),
    { kind: 'start', label: 'kh-a' },
    { kind: 'start', label: 'kh-b' },
    ...seat('kh-a'),
    ...seat('kh-b'),
    ...[0, 1, 2, 3].flatMap(() => [call('kh-a', 'dkg', ...kh), call('kh-b', 'dkg', ...kh)]),
    call('kh-a', 'dkg-status', '--network', OFFICER_NET, '--election', OFFICER_ELECTION),
    o('mint', '--network-hash', NET, '--code-file', code, '--fingerprint-file', secret('vote-fp')),
    ...voters.map((label): Step => ({ kind: 'start', label })),
    ...voters.flatMap(ceremony),
    // Before a vote is saved, send refuses its arguments, then finds nothing to send.
    call('v1', 'send', ...n, ...t),
    call('v1', 'send', ...n, ...e, ...t, '--probe-budget-ms', '999'),
    call('v1', 'send', ...n, ...e, ...t, '--pool-quiet-ms', '99999'),
    call('v1', 'send', ...n, ...e, ...t),
    { kind: 'pause', label: 'v1', ms: 305_000, since: 4 },
    ...voters.flatMap((v) => [call(v, 'election', ...n), call(v, 'cast', ...n, ...e, ...t)]),
    // The three send at once; each waits for its pool.
    ...voters.map((v): Step => ({ ...call(v, 'send', ...send), group: 'pool' })),
    // Sent already: the vote is in a block, and no prompt is made.
    ...voters.flatMap((v) => [call(v, 'send', ...send), call(v, 'readback')]),
    // Counted: the results read refuses until the keys are released and the officer tallies.
    call('v1', 'results', ...n),
    call('v1', 'results', ...n, ...e, '--wait-ms', 'x'),
    call('v1', 'results', ...n, ...e),
    call('kh-a', 'release', ...khAt, ...waiting),
    call('kh-b', 'release', ...khAt, ...waiting, '--await-count', '2'),
    o('release-window', ...n, ...e, '--await-released', '2'),
    o('tally', ...n, ...e, ...t),
    call('v2', 'results', ...n, ...e),
    o('publish', ...n, ...e, ...t),
    ...voters.map((v) => call(v, 'results', ...n, ...e, '--require-published', 'true')),
    o('results', ...n, ...e, '--require-published', 'true'),
    // Certification opens five minutes after voting closes (upstream's timeline): the counted tally.
    o('certifications', ...n, ...e),
    { kind: 'pause', label: 'officer', ms: 670_000, since: 4 },
    o('certify-election', ...n, ...e, '--outcome', 'positive', '--statement', 'counted', ...t),
    o('certifications', ...n, ...e),
  ];
})();

const VOTED: Step[] = (() => {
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
  const code = secret('vote-code');
  const n = ['--network', NET];
  const t = ['--token-file', TOKEN];
  const e = ['--election', ELECTION];
  const at = ['--network', NET, '--authority', AUTHORITY];
  return [
    { kind: 'start', label: 'officer', flags: ['--accept-token-attestations'] },
    o('found', '--name', 'River Town', ...t),
    o('authority-id', '--network-hash', NET),
    o('create-election', ...n, ...t, '--lead-ms', '90000', '--window-ms', '600000'),
    o('ballot-submit', ...n, ...e, ...t),
    o('task-sign', ...n, ...e, '--ballot', BALLOT, ...t),
    o('enable-intake', ...at, ...t),
    o('mint', '--network-hash', NET, '--code-file', code, '--fingerprint-file', secret('vote-fp')),
    { kind: 'start', label: 'v1' },
    v('join', '--code-file', code, ...t),
    v('election', ...n),
    v('register', ...n, '--registrant-file', privateFile('registrant-full.json'), ...e, ...t),
    v('stage-association', ...n, ...t),
    o('peer-sync', ...at, ...t),
    o('registrations', ...at),
    o('approve', ...at, '--request', REQUEST, '--checklist', 'id', ...t),
    o('peer-sync', ...at, ...t),
    v('answer-challenge', ...n, ...t, '--wait-ms', '5000'),
    o('peer-sync', ...at, ...t),
    v('read-decision', ...n, '--wait-for', 'registered', '--wait-ms', '5000'),
    v('cast', ...n, ...e, ...t),
    v('receipt', ...n, ...e, '--out-file', secret('receipt-0'), ...t),
    v('cast', ...n, ...t),
    v('cast', ...n, '--election', 'no/such', ...t),
    v('cast', ...n, ...e, '--choice-index', '64', ...t),
    v('cast', ...n, ...e, '--choice-index', '1', '--selections-file', '/nonexistent', ...t),
    v('cast', ...n, ...e, '--selections-file', 'relative.json', ...t),
    v('cast', ...n, ...e),
    v('cast', ...n, '--election', 'election-1', ...t),
    v('receipt', ...n, ...e, ...t),
    v('receipt', ...n, '--out-file', secret('receipt-x'), ...t),
    { kind: 'pause', label: 'v1', ms: 100_000 },
    v('election', ...n),
    v('eligibility', ...n, '--choice-index', '1', ...t),
    v('cast', ...n, ...e, '--choice-index', '1', ...t),
    v('eligibility', ...n, ...t),
    v('cast', ...n, ...e, ...t),
    v('receipt', ...n, ...e, '--out-file', secret('receipt-1'), ...t),
    v('receipt', ...n, ...e, '--out-file', secret('receipt-1'), ...t),
    v('receipt', ...n, ...e, '--out-file', secret('receipt-2')),
    v('readback'),
    o('stop'),
    v('stop'),
  ];
})();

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
      o('bridge-sync', ...AT_AUTHORITY, '--x', '1'),
      o('bridge-sync', ...AT_AUTHORITY, ...T),
      o('bridge-sync', '--network', NET, '--authority', 'abcdef12'),
      o('bridge-sync', ...AT_AUTHORITY),
      o('set-bridge-url', ...AT_AUTHORITY, '--url', `${BRIDGE}/broken`, ...T),
      o('bridge-sync', ...AT_AUTHORITY),
      o('set-bridge-url', ...AT_AUTHORITY, '--url', `${BRIDGE}/empty/`, ...T),
      o('bridge-sync', ...AT_AUTHORITY),
      o('set-bridge-url', ...AT_AUTHORITY, '--url', `${BRIDGE}/empty`, ...T),
      o('bridge-sync', ...AT_AUTHORITY),
      o('bridge-config', ...AT_AUTHORITY),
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
  ceremony: CEREMONY,
  decisions: DECISIONS,
  roster: ROSTER,
  associated: ASSOCIATED,
  voted: VOTED,
  pooled: POOLED,
  reassociated: REASSOCIATED,
  disclosed: DISCLOSED,
  // One keyholder seat, so the keyholder runs the whole DKG alone (track 4).
  // Two keyholders take turns: each `dkg` call drives once and gives up at its bound (track 4).
  dkg: (() => {
    const o = (verb: string, ...flags: string[]): Step => ({
      kind: 'call',
      label: 'officer',
      role: 'officer',
      verb,
      flags,
    });
    const k = (label: Label, verb: string, ...flags: string[]): Step => ({
      kind: 'call',
      label,
      role: 'keyholder',
      verb,
      flags,
    });
    const code = secret('kh-code');
    const fp = secret('kh-fp');
    const at = ['--network', OFFICER_NET, '--election', OFFICER_ELECTION];
    const once = ['--token-file', TOKEN, '--bound-ms', '1000'];
    const join = (label: 'kh-a' | 'kh-b'): Step =>
      k(
        label,
        'join',
        '--code-file',
        code,
        '--expect-fingerprint-file',
        fp,
        '--network-hash',
        OFFICER_NET,
        '--expect-name',
        'River Town',
        '--token-file',
        TOKEN,
      );
    const accept = (label: 'kh-a' | 'kh-b'): Step =>
      k(
        label,
        'accept',
        '--network',
        OFFICER_NET,
        '--share-file',
        share(`seat-${label}`),
        '--token-file',
        TOKEN,
      );
    const turns: Step[] = [];
    for (let i = 0; i < 6; i++)
      turns.push(
        k('kh-a', 'dkg', ...at, ...once),
        k('kh-a', 'dkg-status', ...at),
        k('kh-b', 'dkg', ...at, ...once),
        k('kh-b', 'dkg-status', ...at),
      );
    return [
      { kind: 'start', label: 'officer' },
      o('found', '--name', 'River Town', '--token-file', TOKEN),
      o('mint', '--network-hash', NET, '--code-file', code, '--fingerprint-file', fp),
      o(
        'create-election',
        '--network',
        NET,
        '--token-file',
        TOKEN,
        '--keyholders',
        'kh-a',
        '--threshold',
        '1',
      ),
      o('create-election', '--network', NET, '--token-file', TOKEN),
      o('invite-keyholder', ...IN_ELECTION, '--token-file', TOKEN, '--name', 'kh-a'),
      o('invite-keyholder', ...IN_ELECTION, '--token-file', TOKEN, '--name', 'kh-b'),
      { kind: 'start', label: 'kh-a' },
      { kind: 'start', label: 'kh-b' },
      k('kh-a', 'dkg-status', ...at),
      join('kh-a'),
      k('kh-a', 'dkg-status', ...at),
      k('kh-a', 'dkg', ...at, '--token-file', TOKEN),
      accept('kh-a'),
      k('kh-a', 'dkg-status', ...at),
      k('kh-a', 'dkg-status', '--network', OFFICER_NET),
      k('kh-a', 'dkg-status', ...at, '--x', '1'),
      k('kh-a', 'dkg', ...at, '--bound-ms', '1000'),
      k('kh-a', 'dkg', ...at, ...once),
      join('kh-b'),
      accept('kh-b'),
      k('kh-b', 'dkg-status', ...at),
      ...turns,
      o('election', ...IN_ELECTION),
      k('kh-a', 'readback'),
      o('stop'),
      k('kh-a', 'stop'),
      k('kh-b', 'stop'),
    ];
  })(),
  release: (() => {
    const o = (verb: string, ...flags: string[]): Step => ({
      kind: 'call',
      label: 'officer',
      role: 'officer',
      verb,
      flags,
    });
    const k = (label: Label, verb: string, ...flags: string[]): Step => ({
      kind: 'call',
      label,
      role: 'keyholder',
      verb,
      flags,
    });
    const code = secret('kh-code');
    const fp = secret('kh-fp');
    const at = ['--network', OFFICER_NET, '--election', OFFICER_ELECTION];
    const once = ['--token-file', TOKEN, '--bound-ms', '1000'];
    // The release window opens about 4.5 minutes after the election is made (upstream's shortest
    // timeline), so a release waits for it, past the client's default call timeout.
    const waiting = ['--token-file', TOKEN, '--wait-ms', '420000', '--timeout-ms', '600000'];
    const seat = (label: 'kh-a' | 'kh-b'): Step[] => [
      k(
        label,
        'join',
        '--code-file',
        code,
        '--expect-fingerprint-file',
        fp,
        '--network-hash',
        OFFICER_NET,
        '--expect-name',
        'River Town',
        '--token-file',
        TOKEN,
      ),
      k(
        label,
        'accept',
        '--network',
        OFFICER_NET,
        '--share-file',
        share(`seat-${label}`),
        '--token-file',
        TOKEN,
      ),
    ];
    const turns: Step[] = [];
    for (let i = 0; i < 4; i++)
      turns.push(k('kh-a', 'dkg', ...at, ...once), k('kh-b', 'dkg', ...at, ...once));
    return [
      { kind: 'start', label: 'officer' },
      o('found', '--name', 'River Town', '--token-file', TOKEN),
      o('mint', '--network-hash', NET, '--code-file', code, '--fingerprint-file', fp),
      o(
        'create-election',
        '--network',
        NET,
        '--token-file',
        TOKEN,
        '--lead-ms',
        '90000',
        '--window-ms',
        '60000',
      ),
      o('invite-keyholder', ...IN_ELECTION, '--token-file', TOKEN, '--name', 'kh-a'),
      o('invite-keyholder', ...IN_ELECTION, '--token-file', TOKEN, '--name', 'kh-b'),
      { kind: 'start', label: 'kh-a' },
      { kind: 'start', label: 'kh-b' },
      k('kh-a', 'release', ...at, '--token-file', TOKEN),
      ...seat('kh-a'),
      ...seat('kh-b'),
      ...turns,
      // A keyholder's daemon restarts between the ceremony and the release: its share is kept.
      k('kh-b', 'stop'),
      { kind: 'start', label: 'kh-b' },
      k('kh-a', 'release', '--network', OFFICER_NET, '--token-file', TOKEN),
      k('kh-a', 'release', ...at, '--token-file', TOKEN, '--x', '1'),
      k('kh-a', 'release', ...at, '--token-file', TOKEN, '--await-count', '17'),
      k('kh-a', 'release', ...at, '--token-file', TOKEN),
      k('kh-a', 'release', ...at, '--wait-ms', '1000'),
      o('release-window', ...IN_ELECTION),
      o('release-window', ...IN_ELECTION, '--wait-ms', 'x'),
      o('release-window', ...IN_ELECTION, '--await-released', '17'),
      o('release-window', ...IN_ELECTION, '--token-file', TOKEN),
      o('release-window', '--network', NET),
      o('release-window', ...IN_ELECTION, '--wait-ms', '420000', '--timeout-ms', '600000'),
      k('kh-a', 'release', ...at, ...waiting),
      k('kh-b', 'release', ...at, ...waiting, '--await-count', '2'),
      k('kh-a', 'release', ...at, '--token-file', TOKEN),
      o('release-window', ...IN_ELECTION, '--await-released', '2'),
      o('results', ...IN_ELECTION, '--require-published', '1'),
      o('tally', '--network', NET, '--token-file', TOKEN),
      o('tally', ...IN_ELECTION),
      o('tally', ...IN_ELECTION, '--token-file', TOKEN),
      o('results', ...IN_ELECTION),
      k('kh-b', 'results', ...at),
      o('publish', ...IN_ELECTION),
      o('publish', ...IN_ELECTION, '--token-file', TOKEN),
      o('publish', ...IN_ELECTION, '--token-file', TOKEN),
      o('results', ...IN_ELECTION, '--require-published', 'true'),
      k('kh-a', 'results', ...at, '--require-published', 'true', '--wait-ms', 'x'),
      k('kh-a', 'results', ...at, '--require-published', 'true'),
      o('certifications', ...IN_ELECTION),
      o('certify-election', ...IN_ELECTION, '--token-file', TOKEN),
      o('certify-election', ...IN_ELECTION, '--outcome', 'positive'),
      o('certify-election', ...IN_ELECTION, '--outcome', 'positive', '--token-file', TOKEN),
      // Certification opens three minutes after the release window (upstream's timeline).
      { kind: 'pause', label: 'officer', ms: 190_000 },
      o(
        'certify-election',
        ...IN_ELECTION,
        '--outcome',
        'positive',
        '--statement',
        'checked',
        '--token-file',
        TOKEN,
      ),
      o('certify-election', ...IN_ELECTION, '--outcome', 'negative', '--token-file', TOKEN),
      o('certifications', ...IN_ELECTION),
      o('election', ...IN_ELECTION),
      k('kh-a', 'readback'),
      k('kh-b', 'readback'),
      o('stop'),
      k('kh-a', 'stop'),
      k('kh-b', 'stop'),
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
    const ob = (verb: string, ...flags: string[]): Step => ({
      kind: 'call',
      label: 'officer-b',
      role: 'officer',
      verb,
      flags,
    });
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
      // A second officer's device joins the network through the same code.
      { kind: 'start', label: 'officer-b' },
      ob('join', ...join, '--expect-name', 'River Town'),
      ob('join', ...join, '--expect-name', 'River Town', '--token-file', TOKEN),
      ob('join', ...join, '--expect-name', 'River Town', '--token-file', TOKEN),
      ob('readback'),
      o('stop'),
      k('stop'),
      ob('stop'),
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
 * Seed 7 (`TOUR_SEED`) is a tour, not a draw: the officer founds a network, reads it, and walks an
 * administration change through each of its states in turn, then sends, lists and answers
 * invitations, so every answer of the stateful verbs is compared on every run, which random draws
 * reach only by luck. A change is proposed and seen pending, a second is refused while it is, it
 * is cancelled and a second cancel refused, then two changes take effect at once and a third would
 * leave nobody able to revise the administration. Each peer reads back before the end.
 */
function tour(built: readonly string[]): Step[] {
  const net = ['--network', NET];
  const token = ['--token-file', TOKEN];
  const calls: [string, string[]][] = [
    ['found', ['--name', 'River Town', ...token]],
    ['network', net],
    ['authority-id', ['--network-hash', NET]],
    ['admin', net],
    // While the founder still holds `cap`: this phone serves its authority, then stops.
    ['served-authorities', net],
    ['serve-authority', [...net, '--authority', AUTHORITY, ...token]],
    ['served-authorities', net],
    ['authority-peers', net],
    ['unserve-authority', [...net, '--authority', AUTHORITY, ...token]],
    ['served-authorities', net],
    // The founding bundle exports only while the founding administration stands (upstream D-38).
    [
      'export-founding-bundle',
      [
        ...net,
        '--bundle-file',
        '$secret/founding.bundle',
        '--fingerprint-file',
        '$secret/founding.fp',
        ...token,
      ],
    ],
    ['inspect-founding-bundle', ['--bundle-file', '$secret/founding.bundle']],
    [
      'import-founding-bundle',
      ['--bundle-file', '$secret/founding.bundle', '--fingerprint-file', '$secret/founding.fp'],
    ],
    // A dashboard pairing code is minted only while the founding administration stands, and only
    // by an owner of this peer.
    ['paired-browsers', net],
    ['dashboard-code', ['--network-hash', NET, '--code-file', '$secret/dash0.code', ...token]],
    ['owner-setup', []],
    ['dashboard-code', ['--network-hash', NET, '--code-file', '$secret/dash.code', ...token]],
    ['dashboard-code', ['--network-hash', NET, '--code-file', '$secret/dash.code', ...token]],
    ['dashboard-code', ['--network-hash', NET, '--code-file', '$secret/dash2.code']],
    ['dashboard-code', ['--network-hash', NET, '--code-file', 'dash.code', ...token]],
    ['dashboard-code', ['--network-hash', 'abc', '--code-file', '$secret/x.code', ...token]],
    ['dashboard-code', ['--network-hash', NET, '--code-file', '$secret/y.code', '--x', '1']],
    ['dashboard-code', ['--network-hash', NET, '--code-file', '$secret/dash3.code', ...token]],
    ['paired-browsers', net],
    ['paired-browsers', [...net, '--x', '1']],
    ['revoke-browser', [...net, '--nonce', BROWSER]],
    ['revoke-browser', [...net, '--nonce', BROWSER, ...token]],
    ['paired-browsers', net],
    ['revoke-browser', [...net, '--nonce', BROWSER, ...token]],
    ['revoke-browser', [...net, '--nonce', NO_BROWSER, ...token]],
    ['revoke-browser', [...net, '--nonce', '!', ...token]],
    ['revoke-browser', [...net, ...token]],
    ['paired-browsers', net],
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
    ['tasks', net],
    ['tasks', [...net, '--authority', AUTHORITY]],
    ['tasks', [...net, '--authority', NO_ME8]],
    ['tasks', [...net, '--authority', 'x']],
    ['tasks', [...net, '--authority']],
    ['invites', net],
    ['invite-officer', [...invitee('Asha Rai'), '--share-file', NEW_SHARE, ...token]],
    ['invites', net],
    ['invite-officer', [...invitee('Asha Rai'), '--share-file', SHARE, ...token]],
    ['invite-officer', [...invitee('Asha Rai'), '--share-file', '/tmp/x.share', ...token]],
    [
      'invite-officer',
      [...invitee('Asha Rai'), '--scopes', '', '--share-file', NEW_SHARE, ...token],
    ],
    ['invite-officer', [...net, '--name', '!bad', '--title', 'Clerk', ...token]],
    ['invite-officer', [...net, '--name', 'Asha Rai', '--share-file', NEW_SHARE, ...token]],
    ['invite-officer', [...invitee('Asha Rai'), ...token]],
    ['invite-officer', [...invitee('Asha Rai'), '--share-file', NEW_SHARE, '--x', '1', ...token]],
    [
      'invite-officer',
      [...invitee('Ben Ode'), '--scopes', 'rn,rad,rn', '--share-file', NEW_SHARE, ...token],
    ],
    ['invites', net],
    ['accept-invite', [...net, '--kind', 'officer', '--share-file', SHARE]],
    ['invites', net],
    ['admin', net],
    ['propose-admin', [...net, '--add', ME8, '--title', 'Clerk', ...token]],
    ['accept-invite', [...net, '--kind', 'officer', '--share-file', SHARE]],
    ['accept-invite', [...net, '--kind', 'officer', '--share-file', SHARE, '--decline']],
    ['accept-invite', [...net, '--kind', 'x', '--share-file', SHARE]],
    ['accept-invite', [...net, '--kind', 'officer', '--share-file', '/tmp/none.share']],
    ['accept-invite', [...net, '--kind', 'officer', '--share-file', SHARE, '--no-decline']],
    [
      'accept-invite',
      [...net, '--kind', 'officer', '--share-file', SHARE, '--lookup-timeout-ms', 'x'],
    ],
    ['invite-officer', [...invitee('Cy Lim'), '--share-file', NEW_SHARE, ...token]],
    ['accept-invite', [...net, '--kind', 'authority', '--share-file', SHARE]],
    ['accept-invite', [...net, '--kind', 'officer', '--share-file', SHARE, '--decline']],
    ['invites', net],
    ['invite-authority', [...net, '--name', 'Hill Town', '--share-file', NEW_SHARE, ...token]],
    ['invite-authority', [...net, '--name', '!bad', '--share-file', NEW_SHARE, ...token]],
    ['invite-authority', [...net, '--name', 'Hill Town', ...token]],
    ['invites', net],
    ['accept-invite', [...net, '--kind', 'officer', '--share-file', SHARE]],
    ['accept-invite', [...net, '--kind', 'authority', '--share-file', SHARE]],
    ['accept-invite', [...net, '--kind', 'authority', '--share-file', SHARE]],
    ['invite-authority', [...net, '--name', 'Lake Town', '--share-file', NEW_SHARE, ...token]],
    ['accept-invite', [...net, '--kind', 'authority', '--share-file', SHARE, '--decline']],
    ['invite-officer', [...invitee('Dee Ray'), '--share-file', NEW_SHARE, ...token]],
    ['invites', net],
    ['resend-invite', [...net, '--slot', SLOT]],
    ['resend-invite', [...net, '--slot', SLOT, ...token]],
    ['resend-invite', [...net, '--slot', 'nosuchslot']],
    ['resend-invite', net],
    ['invites', net],
    ['resend-invite', [...net, '--slot', SLOT]],
    ['invites', net],
    ['cancel-invite', [...net, '--slot', SLOT]],
    ['cancel-invite', [...net, '--slot', SLOT]],
    ['invites', net],
    ['authorities', net],
    ['authorities', [...net, '--name', 'River']],
    ['authorities', [...net, '--name', 'Lake']],
    ['authorities', [...net, '--name', '!']],
    ['pin-authority', [...net, '--authority', AUTHORITY]],
    ['pin-authority', [...net, '--authority', AUTHORITY]],
    ['pin-authority', [...net, '--authority', 'zzzzzzzz']],
    ['authorities', net],
    ['unpin-authority', [...net, '--authority', AUTHORITY]],
    ['authorities', net],
    ['authority-peers', net],
    ['add-authority-peer', [...net, '--peer-id-file', '$file/peer-id.txt', ...token]],
    ['add-authority-peer', [...net, '--peer-id-file', '$file/peer-id.txt', ...token]],
    ['add-authority-peer', [...net, '--peer-id-file', '$file/bad-peer-id.txt', ...token]],
    ['add-authority-peer', [...net, '--peer-id-file', '$file/peer-id.txt']],
    ['authority-peers', net],
    ['served-authorities', net],
    ['serve-authority', [...net, '--authority', AUTHORITY, ...token]],
    ['serve-authority', [...net, '--authority', AUTHORITY, ...token]],
    ['serve-authority', [...net, '--authority', 'zzzzzzzz', ...token]],
    ['served-authorities', net],
    ['authority-peers', net],
    ['remove-authority-peer', [...net, '--authority-peer', AUTHORITY_PEER_ID.slice(-8), ...token]],
    ['remove-authority-peer', [...net, '--authority-peer', AUTHORITY_PEER_ID.slice(-8), ...token]],
    ['remove-authority-peer', [...net, '--authority-peer', 'x', ...token]],
    ['authority-peers', net],
    ['unserve-authority', [...net, '--authority', AUTHORITY, ...token]],
    ['unserve-authority', [...net, '--authority', AUTHORITY, ...token]],
    ['served-authorities', net],
    ['authority-peers', net],
    ['polling-devices', net],
    ['add-polling-device', [...net, '--hash', DEVICE_A, '--label', 'Ward 4 desk', ...token]],
    ['add-polling-device', [...net, '--hash', DEVICE_A, ...token]],
    ['add-polling-device', [...net, '--hash', 'abc', ...token]],
    ['add-polling-device', [...net, '--hash', DEVICE_B, '--label', '<b>', ...token]],
    ['add-polling-device', [...net, '--hash', DEVICE_B, '--label', ' ', ...token]],
    ['polling-devices', net],
    ['remove-polling-device', [...net, '--hash', DEVICE_A, ...token]],
    ['remove-polling-device', [...net, '--hash', DEVICE_A, ...token]],
    ['remove-polling-device', [...net, '--hash', 'x', ...token]],
    ['polling-devices', net],
    ['user', net],
    ['user-history', net],
    ['add-key', [...net, ...token]],
    ['user', net],
    ['revoke-key', [...net, '--key', ADDED_KEY, ...token]],
    ['revoke-key', [...net, '--key', ADDED_KEY, ...token]],
    ['revoke-key', [...net, '--key', 'zz', ...token]],
    ['revoke-key', [...net, '--key', ADDED_KEY]],
    ['add-key', [...net, '--recovery', ...token]],
    ['add-key', [...net, '--recovery', ...token]],
    ['add-key', [...net, '--recovery', 'yes', ...token]],
    ['user', net],
    ['user-history', net],
    ['user-history', [...net, '--x', '1']],
    ['capability', []],
    ['owners', []],
    ['owner-key', ['--key-file', '$secret/own-owner.key']],
    ['owner-key', ['--key-file', '$secret/own-owner.key']],
    ['owner-key', []],
    ['add-owner', ['--key-file', '$file/owner-key.txt', '--label', 'Backup phone']],
    ['owner-setup', []],
    ['owner-setup', []],
    ['owner-setup', ['--x', '1']],
    ['capability', []],
    ['capability', ['--x', '1']],
    ['owners', []],
    ['add-owner', ['--key-file', '$file/owner-key.txt', '--label', 'Backup phone']],
    ['add-owner', ['--key-file', '$file/owner-key.txt']],
    ['add-owner', ['--key-file', '$file/bad-owner-key.txt']],
    ['add-owner', ['--key-file', '$file/owner-key.txt', '--label', '<x>']],
    ['owners', []],
    ['remove-owner', ['--owner', OWNER_KEY_TAIL]],
    ['owners', []],
    ['remove-owner', ['--owner', OWNER_KEY_TAIL]],
    ['owners', []],
    ['sync-status', []],
    ['sync-status', []],
    ['sync-status', ['--x', '1']],
    ['inspect-founding-bundle', ['--bundle-file', '$secret/net.bundle']],
    [
      'export-founding-bundle',
      [
        ...net,
        '--bundle-file',
        '$secret/net.bundle',
        '--fingerprint-file',
        '$secret/net.fp',
        ...token,
      ],
    ],
    [
      'export-founding-bundle',
      [
        ...net,
        '--bundle-file',
        '$secret/net.bundle',
        '--fingerprint-file',
        '$secret/net.fp',
        ...token,
      ],
    ],
    [
      'export-founding-bundle',
      [
        ...net,
        '--bundle-file',
        '$secret/x.bundle',
        '--fingerprint-file',
        '$secret/x.bundle',
        ...token,
      ],
    ],
    ['export-founding-bundle', [...net, '--fingerprint-file', '$secret/y.fp', ...token]],
    ['inspect-founding-bundle', ['--bundle-file', '$secret/net.bundle']],
    ['inspect-founding-bundle', ['--bundle-file', '$file/bad-owner-key.txt']],
    ['inspect-founding-bundle', ['--bundle-file', 'rel']],
    [
      'import-founding-bundle',
      ['--bundle-file', '$secret/net.bundle', '--fingerprint-file', '$secret/net.fp'],
    ],
    [
      'import-founding-bundle',
      ['--bundle-file', '$secret/net.bundle', '--fingerprint-file', '$file/bad-owner-key.txt'],
    ],
    [
      'import-founding-bundle',
      ['--bundle-file', '$file/bad-owner-key.txt', '--fingerprint-file', '$secret/net.fp'],
    ],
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
    // Every peer's own readback, so each role's answer is compared on every run.
    ...LABELS.filter((label) => label !== 'officer').map((label): Step => ({
      kind: 'call',
      label,
      role: PEERS[label],
      verb: 'readback',
      flags: [],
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
 * The officer's happy path, in the order each verb needs the one before, then its `readback` and
 * each other role's: seed 0's script. Random scripts reach a verb that needs an election rarely, so
 * this one makes sure each built verb's answer, and not only its refusals, is compared with
 * upstream's.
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
  // The officer's readback counts the prompts each verb asked for.
  steps.push({ kind: 'call', label: 'officer', role: 'officer', verb: 'readback', flags: [] });
  steps.push({ kind: 'call', label: 'officer', role: 'officer', verb: 'stop', flags: [] });
  // Every role answers its common verbs.
  for (const label of ['kh-a', 'v1'] as const) {
    const role = PEERS[label];
    steps.push({ kind: 'start', label });
    // A keyholder answers whether it can mint voter codes.
    if (role === 'keyholder' && built.includes('capability'))
      steps.push({ kind: 'call', label, role, verb: 'capability', flags: [] });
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
