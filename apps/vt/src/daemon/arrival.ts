/**
 * The courier's door into a daemon's store: the same `Door` every party of the in-process world uses
 * (plan 1.3, laws H3, C5 and H4). A record whose concept the role does not declare, or that carries a
 * role its concept does not list, is quarantined with the registry's reason. A daemon that holds no
 * network yet has no directory, and quarantines every declared record too, as `this peer is on no
 * network yet`: kept, and read by no view. Once it holds one, each arrival is checked against the
 * keys its held records name (`directoryOf`), as its own writes are; that is how replicated records
 * get in (plan 2.2, law C6).
 *
 * An officer's daemon admits what the authority's officers hold among themselves as well as the
 * shared concepts; a voter's or a keyholder's admits only the shared ones, so drafts and final votes
 * never get past it (ADR-0005, law T9).
 *
 * The directory a door checks against is kept as records come in, one pass over the store per batch
 * of arrivals (`Door.arriveMany`): a voter taking a network's log at join does not rebuild it from
 * the whole log for every record. A directory for waiting records is a child overlay, so the held
 * directory is not copied per record either.
 *
 * @module
 */

import { PenLog, canonical, targets, type Rec, type Registry as Concepts } from '@cosys/meta';

import { NotKept, type Arrival } from '../boxes/courier';
import type { StorageBox } from '../boxes/storage';
import type { WaitingBox } from '../boxes/waiting';
import {
  ASSOCIATION,
  ELECTION_WITNESS,
  INVITATION,
  INVITATION_ANSWER,
  NETWORK,
  RETRACTION,
  USER_KEY,
  VOTE_BLOCK,
  VOTE_BLOCK_VOTER,
  authorityRegistry,
  key,
  sharedRegistry,
} from '../concepts';
import type { Role } from '../ctl/protocol';
import { Door, type Prepare } from '../door';
import { isCeremonyRequest } from '../election/ceremony';
import { isReassociation } from '../election/reassociation';
import { userIdOf } from '../governance/found';
import { inviteeOf } from '../governance/invite';
import { Directory, signatureRefusal } from '../signing';

/** The concepts each role's daemon admits from the courier. */
export const CONCEPTS_FOR: Readonly<Record<Role, () => Concepts>> = {
  officer: authorityRegistry,
  keyholder: sharedRegistry,
  voter: sharedRegistry,
};

type Body = Readonly<Record<string, unknown>>;
const bodyOf = (r: Rec): Body => r.body as Body;

export interface ArrivalDoor extends Arrival {
  /** Takes a set of records together, one store read and one turn at the door. */
  arriveMany(records: readonly Rec[]): Promise<void>;
}

interface HeldState {
  ref: PenLog;
  size: number;
  last: Rec | null;
  hasNetwork: boolean;
  /** `directoryOf(held)`: the keys held records name, in canonical order. */
  plain: Directory;
  /** For a member's door: plain plus associated devices and self-keyed requests. */
  member: Directory | null;
  memberDirty: boolean;
  selfKeys: { name: string; key: string }[];
  /**
   * The key of every device ever associated, removed ones too. A record a device signed before its
   * removal may arrive after it, and which votes count is decided over the whole log, not by what
   * arrived first (`signsFor` in `validation.ts`; ADR-0005, amendment of 2026-12-28).
   */
  deviceKeys: { name: string; key: string }[];
  named: Set<string>;
  answersByInv: Map<string, Rec[]>;
  answersByAuthor: Map<string, Rec[]>;
  /**
   * For an officer's door: whether a request is another officer's to read, sealed to an intake key
   * this officer does not hold. Such a request's key is known at the door; one sealed to this
   * officer waits for its peer-sync, as upstream reads it (2026-12-18).
   */
  foreign: ((r: Rec) => boolean) | null;
  /** The keys of the held requests `foreign` admits, and plain plus them; built when first read. */
  foreignKeys: { name: string; key: string }[];
  foreignDir: Directory | null;
  /** Every name a held record gives a key to, in any of the directories above, and the first key. */
  keyed: Map<string, string>;
}

const addKey = (dir: Directory, name: string, k: string): void => {
  try {
    dir.add(name, k, 'person');
  } catch {
    // a name the directory already holds keeps its key
  }
};

const answerUser = (r: Rec): string => String(bodyOf(r).user);

/** The accepted answer's user when its invitation is held and its signature holds, else null. */
function acceptedOf(st: HeldState, held: PenLog, r: Rec): string | null {
  if (r.concept !== key(INVITATION_ANSWER) || bodyOf(r).accepted !== true) return null;
  const inv = held.get(r.refs[0]?.target ?? '');
  if (inv?.concept !== key(INVITATION)) return null;
  return signatureRefusal(st.plain, r) === null ? answerUser(r) : null;
}

/** Rechecks the answers whose referenced invitation just arrived. */
function recheckByInvitation(st: HeldState, held: PenLog, invitationId: string): void {
  for (const r of st.answersByInv.get(invitationId) ?? []) {
    const user = acceptedOf(st, held, r);
    if (user !== null) st.named.add(user);
  }
}

/** Rechecks the answers authored by a name whose key just entered the directory. */
function recheckByAuthor(st: HeldState, held: PenLog, author: string): void {
  for (const r of st.answersByAuthor.get(author) ?? []) {
    const user = acceptedOf(st, held, r);
    if (user !== null) st.named.add(user);
  }
}

function addPlain(st: HeldState, name: string, k: string): void {
  if (st.member?.hasOwn(name)) st.memberDirty = true;
  if (st.foreignDir?.hasOwn(name)) st.foreignDir = null;
  const had = st.plain.get(name);
  if (had && had.key === k) return;
  addKey(st.plain, name, k);
}

/**
 * The name a record gives a key to, in whichever of the state's directories, and the key: the order
 * two records are taken in matters only when they give one name different keys, since a name keeps
 * its first key.
 */
function keyedBy(r: Rec): [string, string] | null {
  const b = bodyOf(r);
  if (r.concept === key(USER_KEY)) return [String(b.user), String(b.key)];
  if (r.concept === key(ELECTION_WITNESS)) return [String(b.tsa), String(b.key)];
  if (r.concept === key(INVITATION)) {
    const k = String(b.inviteKey);
    return [inviteeOf(k), k];
  }
  if (r.concept === key(ASSOCIATION) && targets(r, 'supersedes').length === 0) {
    const k = String(b.deviceKey);
    return [userIdOf(k), k];
  }
  if (
    (isCeremonyRequest(r) || isReassociation(r)) &&
    typeof b.key === 'string' &&
    r.author === userIdOf(b.key)
  )
    return [r.author, b.key];
  return null;
}

/**
 * Whether records taken out of canonical order leave the state a rebuild would: none gives a name a
 * key other than the one a held record or another of them gives it (2026-12-18: with several officers, records arrive out of
 * order all the time, and each arrival rebuilt the state from the whole log).
 */
function takenInAnyOrder(st: HeldState, records: readonly Rec[]): boolean {
  const names = new Map<string, string>();
  for (const r of records) {
    const k = keyedBy(r);
    if (k === null) continue;
    const had = st.keyed.get(k[0]) ?? names.get(k[0]);
    if (had !== undefined && had !== k[1]) return false;
    names.set(k[0], k[1]);
  }
  return true;
}

/** Adds one record to the held state, in canonical order, as `directoryOf` reads the log. */
function addRecord(st: HeldState, held: PenLog, r: Rec): void {
  const keyed = keyedBy(r);
  if (keyed !== null && !st.keyed.has(keyed[0])) st.keyed.set(keyed[0], keyed[1]);
  const b = bodyOf(r);
  if (r.concept === key(NETWORK)) st.hasNetwork = true;
  if (r.concept === key(USER_KEY)) {
    const name = String(b.user);
    addPlain(st, name, String(b.key));
    recheckByAuthor(st, held, name);
  }
  if (r.concept === key(ELECTION_WITNESS)) {
    const name = String(b.tsa);
    addPlain(st, name, String(b.key));
    recheckByAuthor(st, held, name);
  }
  if (r.concept === key(INVITATION)) {
    const inviteKey = String(b.inviteKey);
    addPlain(st, inviteeOf(inviteKey), inviteKey);
    recheckByInvitation(st, held, r.id);
  }
  if (r.concept === key(INVITATION_ANSWER)) {
    const inv = String(r.refs[0]?.target ?? '');
    const byInv = st.answersByInv.get(inv);
    if (byInv) byInv.push(r);
    else st.answersByInv.set(inv, [r]);
    const byAuthor = st.answersByAuthor.get(r.author);
    if (byAuthor) byAuthor.push(r);
    else st.answersByAuthor.set(r.author, [r]);
    const user = acceptedOf(st, held, r);
    if (user !== null) st.named.add(user);
  }
  if (r.concept === key(ASSOCIATION)) {
    const deviceKey = String(b.deviceKey);
    st.deviceKeys.push({ name: userIdOf(deviceKey), key: deviceKey });
  }
  if (
    (isCeremonyRequest(r) || isReassociation(r)) &&
    typeof b.key === 'string' &&
    r.author === userIdOf(b.key)
  ) {
    st.selfKeys.push({ name: r.author, key: b.key });
    if (st.foreign?.(r)) {
      st.foreignKeys.push({ name: r.author, key: b.key });
      if (st.foreignDir) addKey(st.foreignDir, r.author, b.key);
    }
  }
}

/** Plain plus the keys of the held requests another officer reads. */
function foreignDirectory(st: HeldState): Directory {
  if (st.foreignDir === null) {
    const dir = st.plain.child();
    for (const k of st.foreignKeys) addKey(dir, k.name, k.key);
    st.foreignDir = dir;
  }
  return st.foreignDir;
}

function rebuildMember(st: HeldState): void {
  const dir = st.plain.child();
  for (const k of st.deviceKeys) addKey(dir, k.name, k.key);
  for (const k of st.selfKeys) addKey(dir, k.name, k.key);
  st.member = dir;
  st.memberDirty = false;
}

function rebuild(st: HeldState, held: PenLog): void {
  st.ref = held;
  st.size = 0;
  st.last = null;
  st.hasNetwork = false;
  st.plain = new Directory();
  st.member = st.member === null ? null : new Directory();
  st.memberDirty = false;
  st.selfKeys = [];
  st.foreignKeys = [];
  st.foreignDir = null;
  st.keyed = new Map();
  st.deviceKeys = [];
  st.named = new Set();
  st.answersByInv = new Map();
  st.answersByAuthor = new Map();
  for (const r of held.records()) {
    addRecord(st, held, r);
    st.last = r;
    st.size += 1;
  }
  if (st.member !== null) rebuildMember(st);
}

/** Takes one record into the state: one that follows every held one, or one `takenInAnyOrder`. */
function take(st: HeldState, held: PenLog, added: Rec): void {
  addRecord(st, held, added);
  if (st.last === null || canonical(st.last, added) < 0) st.last = added;
  if (st.member === null) return;
  if (st.memberDirty) {
    rebuildMember(st);
    return;
  }
  const dir = st.member;
  // The newly added record's device or self-key entries are appended in canonical order.
  if (added.concept === key(ASSOCIATION)) {
    const deviceKey = String(bodyOf(added).deviceKey);
    addKey(dir, userIdOf(deviceKey), deviceKey);
  }
  const lastSelf = st.selfKeys[st.selfKeys.length - 1];
  if (lastSelf && !st.memberDirty) addKey(dir, lastSelf.name, lastSelf.key);
}

/**
 * Records the store took from elsewhere (a verb's writes) since the state last saw `held`, which
 * already holds them: taken in one by one when they all follow the held ones in canonical order, as
 * a rebuild would take them; otherwise the state is rebuilt.
 */
function advance(st: HeldState, held: PenLog, added: readonly Rec[]): void {
  if (st.ref !== held || added.length === 0) return;
  const sorted = [...added].sort(canonical);
  const first = sorted[0];
  if (
    first === undefined ||
    st.size + sorted.length !== held.size ||
    (st.last !== null && canonical(st.last, first) > 0 && !takenInAnyOrder(st, sorted))
  ) {
    rebuild(st, held);
    return;
  }
  for (const r of sorted) take(st, held, r);
  st.size = held.size;
}

function stateOf(st: HeldState, held: PenLog, added: Rec | null): HeldState {
  if (st.ref !== held) {
    rebuild(st, held);
    return st;
  }
  if (added !== null) {
    if (st.size === held.size) return st; // already taken
    if (
      st.size !== held.size - 1 ||
      (st.last !== null && canonical(st.last, added) > 0 && !takenInAnyOrder(st, [added]))
    ) {
      rebuild(st, held);
      return st;
    }
    take(st, held, added);
    st.size = held.size;
    return st;
  }
  if (st.size !== held.size) rebuild(st, held);
  return st;
}

/**
 * What happens to each record the courier hands a daemon: one at a time, through its door. A user's
 * first key names its own user, so it is signed by a key no held record names yet; the door takes
 * it when a vouched user's key is among what arrives and what waits, and the user's other records
 * then follow it in.
 */
export function arrivalDoor(
  storage: StorageBox,
  concepts: Concepts,
  member: (user: string) => boolean = () => false,
  /**
   * The peer also knows each voter by the key its own registration or re-association request
   * carries, as the officer's `peer-sync` does, and each associated device: so it can check the vote
   * blocks and consents it counts (track 5). A daemon sets it for every role but an officer, which
   * knows only the other officers' voters here (`foreign`) and its own at peer-sync.
   */
  asMember = false,
  /**
   * The shortest administration-change delay this peer admits: a peer run for a test party admits
   * what its own officer may propose with `--delay-ms`, as `Doorway.adminDelayMs` says; otherwise
   * a change proposed with a short delay is refused here though its proposer took it (2026-12-18).
   */
  adminDelayMs?: number,
  /**
   * The records the store added since the last call (`boxes/watched.ts`). With it the door keeps one
   * log across arrivals, brought up to date from the feed, rather than reading the whole store into
   * a new log, and rebuilding its directory, for every arrival (2026-12-18).
   */
  feed?: () => readonly Rec[],
  /** For an officer's door: whether a request is another officer's to read (`HeldState.foreign`). */
  foreign?: (r: Rec) => boolean,
  /** Where what waits at the door is kept across restarts (`boxes/waiting.ts`). */
  waiting?: WaitingBox,
): ArrivalDoor {
  const at: {
    concepts: Concepts;
    directory: Directory | null;
    adminDelayMs?: number;
    awaitAuthors: boolean;
  } = {
    concepts,
    directory: null,
    // Records come here from several senders, in no order between them (`Doorway.awaitAuthors`).
    awaitAuthors: true,
    ...(adminDelayMs === undefined ? {} : { adminDelayMs }),
  };
  const door = new Door(storage, at, undefined, waiting);
  const st: HeldState = {
    ref: PenLog.empty(),
    size: -1,
    last: null,
    hasNetwork: false,
    plain: new Directory(),
    member: asMember ? new Directory() : null,
    memberDirty: false,
    selfKeys: [],
    foreign: foreign ?? null,
    foreignKeys: [],
    foreignDir: null,
    keyed: new Map(),
    deviceKeys: [],
    named: new Set(),
    answersByInv: new Map(),
    answersByAuthor: new Map(),
  };
  /**
   * `base` plus the device key of every association held, removed ones too, for a vote's signatures.
   * It gains only the keys new since the last vote, so a vote costs no pass over every device.
   */
  let devices: {
    readonly base: Directory;
    readonly keys: HeldState['deviceKeys'];
    readonly dir: Directory;
    taken: number;
  } | null = null;
  const devicesOver = (base: Directory, keys: HeldState['deviceKeys']): Directory => {
    if (devices?.base !== base || devices.keys !== keys)
      devices = { base, keys, dir: base.child(), taken: 0 };
    for (; devices.taken < keys.length; devices.taken++) {
      const k = keys[devices.taken]!;
      addKey(devices.dir, k.name, k.key);
    }
    return devices.dir;
  };
  const prepare: Prepare = (held, record, added) => {
    const state = stateOf(st, held, added);
    if (!state.hasNetwork) {
      at.directory = null;
      return;
    }
    const offered = [...door.pending(), record];
    // Users vouched by an acceptance in the held log, or by one among the offered records.
    const extraNames: string[] = [];
    for (const r of offered) {
      if (r.concept !== key(INVITATION_ANSWER) || bodyOf(r).accepted !== true) continue;
      const inv = held.get(r.refs[0]?.target ?? '');
      if (inv?.concept !== key(INVITATION)) continue;
      if (signatureRefusal(state.plain, r) === null) extraNames.push(answerUser(r));
    }
    const ok = (user: string): boolean =>
      state.named.has(user) || extraNames.includes(user) || member(user);
    const keys = offered.filter((r) => r.concept === key(USER_KEY) && ok(String(bodyOf(r).user)));
    const vote = (r: Rec): boolean =>
      r.concept === key(VOTE_BLOCK) || r.concept === key(VOTE_BLOCK_VOTER);
    const offeredVote = offered.some(vote);
    if (!asMember) {
      const base = state.foreignKeys.length > 0 ? foreignDirectory(state) : state.plain;
      const foreignOffered = foreign ? offered.filter((r) => foreign(r)) : [];
      if (!offeredVote && keys.length === 0 && foreignOffered.length === 0) {
        at.directory = base;
      } else {
        const dir = (offeredVote ? devicesOver(base, state.deviceKeys) : base).child();
        if (keys.length > 0) {
          for (const r of keys) addKey(dir, String(bodyOf(r).user), String(bodyOf(r).key));
        }
        selfKeyedRecords(dir, foreignOffered);
        at.directory = dir;
      }
      return;
    }
    if (keys.length === 0 && offered.every((r) => !(isCeremonyRequest(r) || isReassociation(r)))) {
      if (st.member === null || st.memberDirty) rebuildMember(state);
      at.directory = state.member;
      return;
    }
    // The kept directory with what is offered over it, unless an offered key is for a name it gives
    // another key: adding every held device to a new one, for each voter's paperwork, cost a peer
    // that receives every vote more for each voter (2026-12-30).
    if (st.member === null || st.memberDirty) rebuildMember(state);
    const kept = state.member!;
    const clash = keys.some((r) => {
      const had = kept.get(String(bodyOf(r).user));
      return had !== undefined && had.key !== String(bodyOf(r).key);
    });
    if (!clash) {
      const over = kept.child();
      for (const r of keys) addKey(over, String(bodyOf(r).user), String(bodyOf(r).key));
      selfKeyedRecords(over, offered);
      at.directory = over;
      return;
    }
    // Offered keys and self-keyed requests come after the held directory and devices, as they do
    // when `deviceDirectoryOf` and `selfKeyed` read `held` plus the offered keys.
    const dir = state.plain.child();
    for (const r of keys) addKey(dir, String(bodyOf(r).user), String(bodyOf(r).key));
    for (const k of state.deviceKeys) addKey(dir, k.name, k.key);
    for (const k of state.selfKeys) addKey(dir, k.name, k.key);
    selfKeyedRecords(dir, offered);
    at.directory = dir;
  };
  prepare.settle = (held, added) => void stateOf(st, held, added);
  // The log the door checks against, kept across arrivals when a feed says what the store added.
  let kept: PenLog | null = null;
  const current = async (): Promise<PenLog | undefined> => {
    if (!feed) return undefined;
    const fresh = feed();
    if (kept === null) {
      kept = PenLog.editable(await storage.log());
      kept.appendAll(fresh);
      return kept;
    }
    const before = kept.size;
    const taken = fresh.filter((r) => !kept!.has(r.id));
    kept.appendAll(taken);
    if (kept.size === before + taken.length) advance(st, kept, taken);
    return kept;
  };
  let turn: Promise<unknown> = Promise.resolve();
  const run = (records: readonly Rec[]): Promise<void> => {
    const next = turn.then(async () => {
      try {
        const from = await current();
        await door.arriveMany(records, prepare, from);
      } catch (e) {
        throw new NotKept('the store did not keep an arrival', { cause: e });
      }
    });
    turn = next.catch(() => undefined);
    return next;
  };
  const arrive = (async (record: Rec) => {
    await run([record]);
  }) as ArrivalDoor;
  arrive.arriveMany = async (records) => {
    await run(records);
  };
  return arrive;
}

/** Adds the key each ceremony request carries, under the user id it names, as `peer-sync` does. */
function selfKeyedRecords(dir: Directory, records: readonly Rec[]): void {
  for (const r of records) {
    const b = bodyOf(r);
    if (
      (isCeremonyRequest(r) || isReassociation(r)) &&
      typeof b.key === 'string' &&
      r.author === userIdOf(b.key)
    )
      addKey(dir, r.author, b.key);
  }
}
