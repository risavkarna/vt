/**
 * ADR-0009's normalisation: removes what neither side chooses, so two answers compare by meaning.
 *
 * - Random ids (peer ids, network, authority and user ids and their 8-character prefixes, network
 *   hashes, owner-set hashes) become `#1`, `#2`, ... in the order each side first shows them, so
 *   the same script must show them in the same order.
 * - An election's timeline keeps its events, each instant as its kind.
 * - A ballot's id, and the path of a private file a verb wrote (`needleFile`, `codeFile`,
 *   `fingerprintFile`, `shareFile`), keep only their kind; so does a seat's `expiresAt`.
 *   `fingerprintFile`, `outFile`), keep only their kind.
 * - An election's id, also inside an engine's message, and the instants it derives from the clock (`votingStartsAt`, `closedAt`,
 *   `date`) keep only their kind.
 * - A registrant's, an association request's and a device key's random ids, a challenge's nonce
 *   (also as `removed`) and a public tier's `cid` are named as ids, and
 *   the instants a registration was received, submitted or decided keep only their kind.
 * - Bookkeeping times (`ms`, `uptimeMs`, `readyMs`, `relayReadyMs`, `createMs`,
 *   `proposeMs`, `submitMs`, `detailMs`, `readMs`, `decideMs`, `publishMs`,
 *   `medianTimeToDecisionMs`) and host measures
 *   (`rssMb`, `heapUsedMb`, and `chars`, the length of a join code in its own wire form, deviation
 *   X8) keep only their kind.
 * - Wall-clock instants an answer names (`effectiveAt`, `cancelled`, a registrant's `expiration`)
 *   become `@1`, `@2`, ... in the
 *   order each side first shows them, so an administration change compares by which change it
 *   names, not by when the run made it. A list of `officers` that are id prefixes is named as ids.
 * - `invites` lists invitations in the order of their content ids, which neither side chooses: an
 *   invitation's `slot` compares as `<slot>` and the list as a set, sorted.
 * - `verbs` lists keep the built verbs only: a `todo` verb is compared once it is built.
 * - Deviation X8: `circuitAddrs`, `controlConnections` and a join code's `members` compare as "one
 *   or more" (upstream shows one address and one connection per relay transport, and a connection
 *   to each peer it joined through; vt has one link, to its relay).
 * - A usage text is presentation: it compares as `<usage>`.
 *
 * `NORMALISER` names this version. A transcript records it, and a replay refuses a transcript
 * recorded by another version: answers normalised by a rule that has since changed must be
 * recorded again, never read as if they still matched (ADR-0009, 2026-12-15).
 *
 * @module
 */

import type { Role } from '../../src/ctl/protocol';

/** The normaliser's version. Bump it in the commit that changes a rule above. */
export const NORMALISER = 1;

export interface Outcome {
  readonly exit: number;
  readonly out: readonly unknown[];
  readonly err: readonly unknown[];
}

export class Ids {
  private readonly seen = new Map<string, string>();
  private readonly instants = new Map<string, string>();
  name(raw: string): string {
    let n = this.seen.get(raw);
    if (!n) this.seen.set(raw, (n = `#${this.seen.size + 1}`));
    return n;
  }
  instant(raw: string): string {
    let n = this.instants.get(raw);
    if (!n) this.instants.set(raw, (n = `@${this.instants.size + 1}`));
    return n;
  }
}

/**
 * Everything the normaliser sets aside, one row each, with the reason neither side chooses it.
 * `docs/adr/0009-bisimulation.md` prints these rows (amendment of 2026-12-15) and
 * `test/diff/exemptions.test.ts` checks that it prints every one: an exemption is a decision on the
 * register, not a rule hidden in this file. The sets below are built from the rows.
 */
export interface Exemption {
  /** The answer fields the row covers, or the one structural rule it names. */
  readonly fields: readonly string[];
  /** What each compares as. */
  readonly as: string;
  /** Why neither side chooses it. */
  readonly why: string;
}

export const EXEMPTIONS: readonly Exemption[] = [
  {
    fields: [
      'ms',
      'uptimeMs',
      'readyMs',
      'relayReadyMs',
      'createMs',
      'proposeMs',
      'submitMs',
      'joinMs',
      'waitMs',
      'waitedMs',
      'digestMs',
      'completeMs',
      'detailMs',
      'readMs',
      'decideMs',
      'publishMs',
      'medianTimeToDecisionMs',
      'castMs',
      'sendMs',
      'revealMs',
      'tallyMs',
      'decryptMs',
    ],
    as: '<time>',
    why: 'bookkeeping: how long a call took on this host',
  },
  {
    fields: ['rssMb', 'heapUsedMb', 'chars'],
    as: '<measure>',
    why: "memory is the host's, and a code's length is its own wire form (X8)",
  },
  {
    fields: [
      'peerId8',
      'recent0',
      'networkHash',
      'networkHash8',
      'authorityId8',
      'me8',
      'id8',
      'id',
      'hash',
      'electionId',
      'ballotId',
      'inviteKey8',
      'userId8',
      'key',
      'task',
      'registrantId',
      'associationRequestId',
      'requestId',
      'deviceKeyTag',
      'deviceKey8',
      'nonce',
      'challengeNonce',
      'jointKeyTag',
      'cid',
      'removed',
      'viewer8',
      'pinned',
      'unpinned',
      'authority8',
      'key8',
      'added',
      'revoked',
      'tallyRoot8',
      'blockRoot8',
      'agreementSha256',
      'tallyRoot',
    ],
    as: '#n',
    why: 'random or key-derived, and each side makes its own: compared up to the order each first shows them',
  },
  {
    fields: ['effectiveAt', 'cancelled', 'expiration'],
    as: '@n',
    why: 'a wall-clock instant the run made, compared by which change it names',
  },
  {
    fields: [
      'savedAt',
      'votingStartsAt',
      'releasingKeysAt',
      'syncedAt',
      'closedAt',
      'date',
      'expiresAt',
      'receivedAt',
      'submittedAt',
      'decidedAt',
      'timestamp',
      'mintedAt',
      'lastSeenAt',
      'publishedAt',
      'certifiedAt',
    ],
    as: '<instant>',
    why: 'an instant an election derives from the clock, or a bookkeeping stamp',
  },
  {
    fields: ['officer', 'authority'],
    as: '<set>',
    why: 'an `invites` list, whose order is the order of content ids neither side chooses',
  },
  {
    fields: ['slot', 'previous'],
    as: '<slot>',
    why: "an invitation's key, a hash neither side chooses",
  },
  {
    fields: [
      'needleFile',
      'codeFile',
      'fingerprintFile',
      'shareFile',
      'outFile',
      'keyFile',
      'bundleFile',
      'choiceFile',
    ],
    as: '<private file>',
    why: 'a path each side writes in its own run directory',
  },
  {
    fields: ['peers'],
    as: '<set>',
    why: "an authority's peers, where this daemon names itself: its own row is `<self>`",
  },
  {
    fields: ['keys'],
    as: 'signing, other, recovery',
    why: "upstream reads a user's keys in public-key order, which neither side chooses",
  },
  {
    fields: ['officers'],
    as: '#n each',
    why: 'id prefixes, as `ids` are',
  },
  {
    fields: ['ballots'],
    as: '#n each',
    why: 'ballot ids, which carry the instant each was submitted',
  },
  {
    fields: ['timeline'],
    as: '<instant>',
    why: "an election's events, each compared by its kind, not by when the run reached it",
  },
  {
    fields: ['ownerSetTag'],
    as: '#n:count',
    why: 'the digest of the owner set, compared as an id and its count',
  },
  {
    fields: ['circuitAddrs', 'members', 'controlConnections'],
    as: '1+',
    why: 'X8: upstream shows one address and one connection per relay transport, vt one',
  },
  {
    fields: ['election-<digits>'],
    as: '#n in a message',
    why: "an engine's message naming an election by the id it derives from the clock",
  },
  {
    fields: ['usage:'],
    as: '<usage>',
    why: 'a usage text is presentation; one-line refusals and exit codes still match',
  },
  {
    fields: ['verbs'],
    as: 'built verbs',
    why: 'a `todo` verb is not compared until it is built; the ratchet checks the list itself',
  },
  {
    fields: ['readyMs=', 'relayReadyMs=', 'ms='],
    as: '=<time>',
    why: "a daemon's printed line, field by field, as its JSON is",
  },
];

const of = (as: string): Set<string> =>
  new Set(EXEMPTIONS.filter((e) => e.as === as).flatMap((e) => e.fields));

const PRIVATE_FILES = of('<private file>');
const EMPTY_OWNER_SET = 'e3b0c442:0';
const TIMES = of('<time>');
/** The lists of invitations `invites` answers. */
const INVITATIONS = new Set(EXEMPTIONS.find((e) => e.fields.includes('officer'))?.fields ?? []);
/** An invitation's slot and the one a resend superseded, which neither side chooses. */
const SLOTS = of('<slot>');
const isRows = (x: unknown): x is Record<string, unknown>[] =>
  Array.isArray(x) && x.every((y) => typeof y === 'object' && y !== null && !Array.isArray(y));
const MEASURES = of('<measure>');
const ORDERED_INSTANTS = of('@n');
const ID8 = /^[0-9a-f]{8}$/;
const IDS = of('#n');
/** Instants an election derives from the clock: compared as their kind. */
const INSTANTS = of('<instant>');

/** Where a user's key sorts when both sides name them: signing, then other, then recovery. */
const keyRank = (row: Record<string, unknown>): number =>
  row.signing === true ? 0 : row.recovery === true ? 2 : 1;

export function normaliseValue(
  v: unknown,
  ids: Ids,
  built: (role: Role) => readonly string[],
): unknown {
  if (Array.isArray(v)) return v.map((x) => normaliseValue(x, ids, built));
  // An engine's message may name an election by its id, which derives from the clock.
  if (typeof v === 'string') return v.replace(/\belection-\d{6,}\b/g, (e) => ids.name(e));
  if (typeof v !== 'object' || v === null) return v;
  const o = v as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(o)) {
    if (TIMES.has(k) && typeof x === 'number') out[k] = '<time>';
    else if (MEASURES.has(k) && typeof x === 'number') out[k] = '<measure>';
    else if (IDS.has(k) && typeof x === 'string') out[k] = ids.name(x);
    else if (ORDERED_INSTANTS.has(k) && typeof x === 'string') out[k] = ids.instant(x);
    else if (SLOTS.has(k) && typeof x === 'string') out[k] = '<slot>';
    // An authority's peers: this daemon's own id differs by side, so the list compares as a set.
    else if (k === 'peers' && isRows(x))
      out[k] = x
        .map((row) => (row.presence === 'this-phone' ? { ...row, peer8: '<self>' } : row))
        .map((row) => normaliseValue(row, ids, built))
        .sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));
    // A user's keys: upstream reads them in public-key order, which neither side chooses. They
    // are named in an order both sides share instead: the signing key, other keys, then recovery.
    else if (k === 'keys' && isRows(x) && x.every((row) => 'key8' in row))
      out[k] = [...x]
        .sort((a, b) => keyRank(a) - keyRank(b))
        .map((row) => normaliseValue(row, ids, built));
    else if (INVITATIONS.has(k) && isRows(x))
      out[k] = x
        .map((row) => ({ ...row, ...('slot' in row ? { slot: '<slot>' } : {}) }))
        .map((row) => normaliseValue(row, ids, built))
        .sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));
    else if (k === 'officers' && Array.isArray(x) && x.every((y) => typeof y === 'string'))
      out[k] = x.map((y: string) => (ID8.test(y) ? ids.name(y) : y));
    else if (PRIVATE_FILES.has(k) && typeof x === 'string') out[k] = '<private file>';
    // A cast's ballots: ids, which carry the instant each ballot was submitted.
    else if (k === 'ballots' && Array.isArray(x) && x.every((y) => typeof y === 'string'))
      out[k] = x.map((y: string) => ids.name(y));
    else if (k === 'timeline' && typeof x === 'object' && x !== null && !Array.isArray(x))
      out[k] = Object.fromEntries(Object.keys(x).map((e) => [e, '<instant>']));
    else if (INSTANTS.has(k) && (typeof x === 'string' || typeof x === 'number'))
      out[k] = '<instant>';
    else if (k === 'ownerSetTag' && typeof x === 'string' && x !== EMPTY_OWNER_SET) {
      const [hash, count] = x.split(':');
      out[k] = `${ids.name(hash ?? '')}:${count ?? ''}`;
    } else if (
      (k === 'circuitAddrs' || k === 'members' || k === 'controlConnections') &&
      typeof x === 'number'
    )
      out[k] = x >= 1 ? '1+' : 0;
    else out[k] = normaliseValue(x, ids, built);
  }
  if (typeof o['role'] === 'string' && Array.isArray(o['verbs'])) {
    const keep = new Set(built(o['role'] as Role));
    out['verbs'] = (o['verbs'] as unknown[]).filter((x) => typeof x === 'string' && keep.has(x));
  }
  return out;
}

/** One printed line: JSON is normalised as a value, a daemon line field by field, a usage text as `<usage>`. */
export function normaliseLine(
  line: string,
  ids: Ids,
  built: (role: Role) => readonly string[],
): unknown {
  if (line.startsWith('usage:')) return '<usage>';
  if (line.startsWith('{')) {
    try {
      return normaliseValue(JSON.parse(line), ids, built);
    } catch {
      return line;
    }
  }
  return line.replace(/\b(readyMs|relayReadyMs|ms)=\d+/g, '$1=<time>');
}

/** Splits printed text into lines, keeping a multi-line usage block as one line. */
export function lines(text: string): string[] {
  if (text.startsWith('usage:')) return [text.split('\n')[0] ?? ''];
  return text.split('\n').filter((l) => l !== '');
}
