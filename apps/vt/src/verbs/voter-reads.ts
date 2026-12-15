/**
 * The voter's read verbs (track 3): `election`, `timeline`, `keyholders`, `registration-fields` and
 * `forget-networks`, in upstream's arguments, refusals and answers (`docs/spec/verbs.md`). They read
 * what the voter's peer holds of a network it joined (`join`, `src/cadre.ts`), as upstream's voter
 * reads its strand: the election picked as upstream's `pickElectionId` picks it, its lifecycle from
 * the timeline as upstream's `deriveTimeline` and `lifecycleFromTimeline` derive it, and the
 * registration form as `registrationFormFields` builds it.
 *
 * @module
 */

import type { PenLog, Rec } from '@cosys/meta';

import { ELECTION_KEY, ELECTION_PROPOSAL, KEY_RELEASE, key } from '../concepts';
import { VerbError, type Answer, type ErrorView } from '../ctl/protocol';
import type { Peer, Registry } from '../daemon/peer';
import { policyOf } from '../election/policy';
import {
  EVENTS,
  electionsOf,
  managersOf,
  type ElectionEvent,
  type ElectionProposalBody,
  type Timeline,
} from '../election/setup';
import { held, networkByHash, networkLog } from './officer';
import { Refusal } from './refusals';
import { voterRefusal } from './join';

type Body = Readonly<Record<string, unknown>>;

const NETWORK_HASH = /^[0-9a-f]{32}$/;
const ELECTION_ID = /^[A-Za-z0-9._-]{1,128}$/;
const PRODUCTION_PARTY = 'votetorrent';

/** Upstream's `NoElectionError`, as the voter's `election` read lets it through. */
export class NoElection extends VerbError {
  constructor() {
    super('NoElectionError', '');
  }
  override view(): ErrorView {
    return {
      name: 'NoElectionError',
      message: 'No election is available on the current network',
      chain: ['NoElectionError'],
    };
  }
}

/** Upstream's `pickVoterArgs`: every key allow-listed and a string or a flag, or `bad-arg`. */
export function pick(args: Answer, allowed: readonly string[]): Answer {
  for (const [k, v] of Object.entries(args)) {
    if (k === 'peer') continue;
    if (!allowed.includes(k)) throw voterRefusal('bad-arg');
    if (typeof v !== 'string' && typeof v !== 'boolean') throw voterRefusal('bad-arg');
  }
  return args;
}

export function party(peer: Peer): void {
  const p = peer.info.party.trim();
  if (p === '') throw voterRefusal('party-missing');
  if (p.toLowerCase() === PRODUCTION_PARTY) throw voterRefusal('production-party');
}

/** Upstream's `requireVoterNetworkArg`. */
export function networkArg(a: Answer): string {
  const v = a.network;
  if (typeof v !== 'string' || v.length === 0) throw voterRefusal('network-required');
  if (!NETWORK_HASH.test(v)) throw voterRefusal('bad-arg');
  return v;
}

/** Upstream's `requireElectionArg`. */
function electionArg(a: Answer): string {
  const v = a.election;
  if (typeof v !== 'string' || v.length === 0) throw voterRefusal('election-required');
  if (!ELECTION_ID.test(v)) throw voterRefusal('bad-arg');
  return v;
}

export interface Opened {
  readonly log: PenLog;
  readonly authority: string;
}

/** The records of a network the voter's peer holds, or upstream's `NetworkOpenError`. */
export async function openVoterNetwork(peer: Peer, hash: string): Promise<Opened> {
  const all = await held(peer);
  const net = networkByHash(all, hash);
  if (!net)
    throw new Refusal('VerbRefusal', 'network-not-open', 'voter verb refused (network-not-open)', [
      'VerbRefusal',
      'NetworkOpenError',
    ]);
  return { log: networkLog(all, net), authority: String((net.body as Body).authority) };
}

/** The elections a voter sees, and the one upstream's `pickElectionId` picks: the only one, or the nearest in date. */
export function pickElection(o: Opened, now: number): Rec<ElectionProposalBody> | undefined {
  const threshold = managersOf(o.log, o.authority, now)?.threshold ?? 1;
  const { current, history } = electionsOf(o.log, o.authority, threshold, now);
  const all = [...current, ...history];
  let best: (typeof all)[number] | undefined;
  let bestDiff = Number.POSITIVE_INFINITY;
  for (const s of all) {
    const diff = Math.abs((s.date ?? 0) - now);
    if (diff < bestDiff || (diff === bestDiff && best !== undefined && s.id < best.id)) {
      best = s;
      bestDiff = diff;
    }
  }
  if (!best) return undefined;
  const id = best.id;
  return o.log
    .records()
    .filter(
      (r): r is Rec<ElectionProposalBody> =>
        r.concept === key(ELECTION_PROPOSAL) &&
        (r.body as ElectionProposalBody).authority === o.authority &&
        (r.body as ElectionProposalBody).election === id,
    )
    .sort((a, b) => b.stamp - a.stamp)[0];
}

/** Upstream's `finestStage`: the last event whose instant has passed. */
export function finestStage(t: Timeline, now: number): ElectionEvent | null {
  let stage: ElectionEvent | null = null;
  for (const e of EVENTS) if (now >= t[e]) stage = e;
  return stage;
}

export type LifecycleState = 'Upcoming' | 'Open' | 'ReleasingKeys' | 'Validation' | 'Complete';

const STAGE_LIFECYCLE: Readonly<Record<ElectionEvent, LifecycleState>> = {
  registrationEnds: 'Upcoming',
  ballotsFinal: 'Upcoming',
  votingStarts: 'Open',
  accruingVotes: 'ReleasingKeys',
  hashingVotes: 'ReleasingKeys',
  releasingKeys: 'ReleasingKeys',
  tallyingStarts: 'Validation',
  validation: 'Validation',
  certificationStarts: 'Validation',
  closed: 'Complete',
};

/** Upstream's `lifecycleFromTimeline`. */
export function lifecycleOf(t: Timeline, now: number): LifecycleState {
  const stage = finestStage(t, now);
  return stage === null ? 'Upcoming' : STAGE_LIFECYCLE[stage];
}

const RELEASE_COUNT_STATES: ReadonlySet<LifecycleState> = new Set([
  'ReleasingKeys',
  'Validation',
  'Complete',
]);

/**
 * How many keyholders have released their share, in the states upstream counts them in and only
 * once the election has a key: each releasing keyholder once, at most the seats.
 */
function keysReleased(
  log: PenLog,
  e: Rec<ElectionProposalBody>,
  state: LifecycleState,
): number | null {
  if (!RELEASE_COUNT_STATES.has(state)) return null;
  const of = (r: Rec): boolean => (r.body as Body).election === e.body.election;
  const rs = log.records();
  if (!rs.some((r) => r.concept === key(ELECTION_KEY) && of(r))) return null;
  const releasers = new Set(
    rs.filter((r) => r.concept === key(KEY_RELEASE) && of(r)).map((r) => r.author),
  );
  return Math.min(releasers.size, e.body.keyholders.length);
}

async function current(
  peer: Peer,
  a: Answer,
): Promise<{ o: Opened; e: Rec<ElectionProposalBody>; now: number }> {
  const o = await openVoterNetwork(peer, networkArg(a));
  const now = Date.now();
  const e = pickElection(o, now);
  if (!e) throw voterRefusal('no-election');
  return { o, e, now };
}

async function election(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const a = pick(args, ['network']);
  party(peer);
  const o = await openVoterNetwork(peer, networkArg(a));
  const now = Date.now();
  const e = pickElection(o, now);
  // Upstream's shared read throws its `NoElectionError` here, which no refusal class wraps.
  if (!e) throw new NoElection();
  const state = lifecycleOf(e.body.timeline, now);
  return {
    id: e.body.election,
    title: e.body.title,
    state,
    keysTotal: e.body.keyholders.length > 0 ? e.body.keyholders.length : null,
    keysReleased: keysReleased(o.log, e, state),
    ms: Math.round(performance.now() - began),
  };
}

async function timeline(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const a = pick(args, ['network']);
  party(peer);
  const { e, now } = await current(peer, a);
  return {
    electionId: e.body.election,
    indeterminate: false,
    currentStageId: finestStage(e.body.timeline, now),
    // Upstream maps each row's `id`, which its rows do not carry: one null a stage.
    stages: EVENTS.map(() => null),
    conflicts: 0,
    ms: Math.round(performance.now() - began),
  };
}

async function keyholders(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const a = pick(args, ['network']);
  party(peer);
  const { o, e, now } = await current(peer, a);
  const total = e.body.keyholders.length;
  return {
    electionId: e.body.election,
    keyholders: e.body.keyholders.map((name) => ({ name })),
    released: keysReleased(o.log, e, lifecycleOf(e.body.timeline, now)),
    total,
    ms: Math.round(performance.now() - began),
  };
}

type Kind =
  | 'firstName'
  | 'lastName'
  | 'dob'
  | 'email'
  | 'phone'
  | 'addressLine1'
  | 'addressLine2'
  | 'addressLine3'
  | 'district'
  | 'party'
  | 'custom';
const KIND_ORDER: readonly Kind[] = [
  'firstName',
  'lastName',
  'dob',
  'email',
  'phone',
  'addressLine1',
  'addressLine2',
  'addressLine3',
  'district',
  'party',
  'custom',
];
const KIND_BY_NAME: Readonly<Record<string, Exclude<Kind, 'custom'>>> = {
  firstname: 'firstName',
  lastname: 'lastName',
  dob: 'dob',
  dateofbirth: 'dob',
  birthdate: 'dob',
  email: 'email',
  emailaddress: 'email',
  phone: 'phone',
  phonenumber: 'phone',
  addressline1: 'addressLine1',
  addressline2: 'addressLine2',
  addressline3: 'addressLine3',
  district: 'district',
  party: 'party',
};
const kindOf = (name: string): Kind =>
  KIND_BY_NAME[name.toLowerCase().replace(/[\s_-]/g, '')] ?? 'custom';

export interface FormField {
  readonly fieldName: string;
  readonly kind: Kind;
  readonly tier: string;
  readonly required: boolean;
}

/** Upstream's default form, for an election with no usable policy. */
const DEFAULT_FORM: readonly FormField[] = [
  { fieldName: 'firstName', kind: 'firstName', tier: 'public', required: true },
  { fieldName: 'lastName', kind: 'lastName', tier: 'public', required: true },
  { fieldName: 'dob', kind: 'dob', tier: 'private', required: true },
  { fieldName: 'email', kind: 'email', tier: 'private', required: true },
  { fieldName: 'phone', kind: 'phone', tier: 'private', required: true },
  { fieldName: 'addressLine1', kind: 'addressLine1', tier: 'private', required: true },
  { fieldName: 'addressLine2', kind: 'addressLine2', tier: 'private', required: false },
  { fieldName: 'addressLine3', kind: 'addressLine3', tier: 'private', required: false },
];

/** Upstream's `registrationFormFields`: one question a kind (or a custom name), in kind order. */
export function formOf(
  rows: readonly { fieldName: string; tier: string; requirement: string }[],
): FormField[] {
  const fields: FormField[] = [];
  const kinds = new Set<Kind>();
  const custom = new Set<string>();
  for (const row of rows) {
    if (row.fieldName.trim() === '' || !['public', 'private', 'selective'].includes(row.tier))
      continue;
    const kind = kindOf(row.fieldName);
    if (kind === 'custom') {
      if (custom.has(row.fieldName)) continue;
      custom.add(row.fieldName);
    } else {
      if (kinds.has(kind)) continue;
      kinds.add(kind);
    }
    fields.push({
      fieldName: row.fieldName,
      kind,
      tier: row.tier,
      required: row.requirement === 'required',
    });
  }
  if (fields.length === 0) return DEFAULT_FORM.map((f) => ({ ...f }));
  return fields.sort(
    (a, b) =>
      KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) ||
      a.fieldName.localeCompare(b.fieldName),
  );
}

async function registrationFields(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const a = pick(args, ['network', 'election']);
  party(peer);
  const network = networkArg(a);
  const electionId = electionArg(a);
  await openVoterNetwork(peer, network);
  // A policy row names its election's proposal, not the network, so it is read from the whole store.
  const rows = policyOf(await held(peer), electionId).fields.map((f) => f.body);
  return {
    electionId,
    policyRows: rows.length,
    defaulted: rows.length === 0,
    fields: formOf(rows),
    ms: Math.round(performance.now() - began),
  };
}

/** Clears the recent list; the networks the peer joined stay held. */
function forgetNetworks(peer: Peer, args: Answer): Answer {
  const began = performance.now();
  pick(args, []);
  party(peer);
  peer.recents.forget();
  return { cleared: true, ms: Math.round(performance.now() - began) };
}

export const VOTER_READ_VERBS: Registry = {
  election,
  timeline,
  keyholders,
  'registration-fields': registrationFields,
  'forget-networks': forgetNetworks,
};
