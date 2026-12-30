/**
 * A peer's membership of its networks (deviation X8): what upstream keeps in a cadre's control
 * database, vt keeps as the peer's own local state, never replicated (ADR-0001 §4).
 *
 * An officer's peer mints a voter join pass (`mint`): a one-key pass, written once as
 * `cadre/invites/<key>.json`. Upstream's mint asks no token, as the app's mint card has no
 * presence prompt, so the pass is the peer's own and no record is signed for it, as a cadre
 * invitation is not a row of the network.
 *
 * A voter's peer joins (`join`) by sending the officer's peer a join request signed with the pass's
 * secret half, over the courier. The officer's peer admits it while the pass runs and has uses
 * left, writes the member once as `cadre/members/<network hash>/<user>.json`, and sends back the
 * network's shared records in bundles (several records to a courier message), then a word that
 * it is done, carrying the count and the digest of the shared set. The voter's peer takes the
 * records only if the founding ones hash to the digest its code names, checks that what it holds
 * matches the count and digest, asks again with its summary when it is short, and
 * stores the records through a door whose directory is the network's own keys, so every record is
 * checked as any arrival is (plan 1.3).
 *
 * Requests and answers are messages, not records of a network: they never reach a store.
 *
 * @module
 */

import { randomBytes } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { bytesToHex, generateSigningKey, signingPublicKey, hexToBytes } from '@cosys/crypto';
import { PenLog, canonical, type Rec, type Registry as Concepts } from '@cosys/meta';

import { bundled, bundleRecords } from './bundles';
import type { CourierBox } from './boxes/courier';
import type { StorageBox } from './boxes/storage';
import { INVITATION, USER_KEY, key } from './concepts';
import { Door } from './door';
import { Interests, countSetOf, forMember, ownerOf, signedFor } from './interest';
import { differing, parseRanges, rangesOf, widthFor } from './ranges';
import {
  VOTER_INVITE_LIFETIME_MS,
  VOTER_INVITE_USES,
  digestOf,
  foundingOf,
  type JoinCode,
} from './governance/join-code';
import { inviteeOf } from './governance/invite';
import { record } from './records';
import { Directory, Signer, signatureRefusal } from './signing';

export const JOIN_REQUEST = 'cosys-join-request';
export const JOIN_ANSWER = 'cosys-join-answer';
/** The most rounds one join makes: a short transfer asks again for what it lacks. */
export const JOIN_ROUNDS = 4;
/** A member's ask for an election's counted records, to recount (interest sets, voter blocks). */
export const FETCH_REQUEST = 'cosys-fetch-request';
export const FETCH_ANSWER = 'cosys-fetch-answer';
export const FETCH_ROUNDS = 3;

/**
 * Where a join's timing goes: one JSON line per join to the file `VT_JOIN_TIMING` names, for the
 * join bench (transfer, door checks and appends apart). Nothing is written when it is unset.
 */
function timing(x: Readonly<Record<string, number>>): void {
  const path = process.env.VT_JOIN_TIMING;
  if (!path) return;
  appendFileSync(path, `${JSON.stringify(x)}\n`);
}

type Body = Readonly<Record<string, unknown>>;
const bodyOf = (r: Rec): Body => r.body as Body;
const passHolder = (passKey: string): string => `join-pass/${passKey}`;

interface Pass {
  readonly networkHash: string;
  readonly key: string;
  readonly expiresAt: number;
  readonly uses: number;
}

/** How a join ended, in upstream's outcome words. */
export type Joined =
  | {
      readonly ok: true;
      readonly outcome: 'joined';
      readonly admittedVia: 'redeemed' | 'already-member';
    }
  | { readonly ok: false; readonly reason: string };

interface Waiting {
  /** The shared records taken for this join so far, by id. */
  readonly received: Map<string, Rec>;
  /** The round this join is waiting on: an answer for another round is ignored. */
  nonce: string;
  /** Resolves the round's wait; null between rounds. */
  answer: ((answer: Body) => void) | null;
}

/** The party a member address names: its last `/p2p/` segment. */
export const partyOf = (address: string): string => address.split('/p2p/').pop() ?? '';

/** The cadre's files: members by network (user to party), auditors by network, joins by network. */
interface Book {
  readonly members: Map<string, Map<string, string | null>>;
  readonly auditors: Map<string, Set<string>>;
  readonly joined: Map<string, string[]>;
  /** The officers that admitted this peer to each network, as their answers named them. */
  readonly officers: Map<string, string[]>;
  /** Each party's memberships, network and user, in the book's order. */
  readonly byParty: Map<string, [string, string][]>;
  /** How many members each pass admitted. */
  readonly redeemed: Map<string, number>;
}

/** A member's file, entered in the book. */
function enter(
  book: Book,
  net: string,
  user: string,
  party: string | null,
  pass: string | null,
): void {
  const held = book.members.get(net) ?? new Map<string, string | null>();
  held.set(user, party);
  book.members.set(net, held);
  if (pass !== null) book.redeemed.set(pass, (book.redeemed.get(pass) ?? 0) + 1);
  if (party === null) return;
  const of = book.byParty.get(party) ?? [];
  of.push([net, user]);
  book.byParty.set(party, of);
}

const partyIn = (x: unknown): string | null => {
  const party = (x as { party?: unknown } | null)?.party;
  return typeof party === 'string' ? party : null;
};

const passIn = (x: unknown): string | null => {
  const pass = (x as { pass?: unknown } | null)?.pass;
  return typeof pass === 'string' ? pass : null;
};

const officersIn = (x: unknown): string[] => {
  const officers = (x as { officers?: unknown } | null)?.officers;
  return Array.isArray(officers)
    ? officers.filter((p): p is string => typeof p === 'string' && /^[0-9a-f]{32}$/.test(p))
    : [];
};

const partiesIn = (x: unknown): string[] => {
  const parties = (x as { parties?: unknown } | null)?.parties;
  return Array.isArray(parties) ? parties.filter((p): p is string => typeof p === 'string') : [];
};

/** Who a push hands records to (`Cadre.made`). */
interface Roster {
  /** Every party, in the order first seen. */
  readonly order: string[];
  readonly users: Map<string, string>;
  readonly partiesOf: Map<string, Set<string>>;
  readonly wide: Set<string>;
}

const NONE: ReadonlySet<string> = new Set();

export class Cadre {
  courier: CourierBox | null = null;
  /**
   * Called after an admitted party was sent every shared record it lacked and every send arrived,
   * and by a party that joined with what it was sent, naming who sent it:
   * the replicator marks those ids handed so it does not send the same log again.
   */
  onSynced: ((party: string, ids: readonly string[]) => void) | null = null;
  /**
   * Called on the joiner's side with the shared records its join door did not store: records the
   * network's own keys cannot check yet, such as another member's signed answer to an election
   * seat. The daemon takes them through its arrival door, where they wait like any arrival. The
   * officer's peer marked them handed (`onSynced`), so no later push carries them again.
   */
  onUnstored: ((records: readonly Rec[]) => Promise<void>) | null = null;
  /** This peer's user id, sent with an admission so the member knows which officer admitted it. */
  me: (() => string | null) | null = null;
  /**
   * The records the store added since the last call (`boxes/watched.ts`). With it the cadre keeps an
   * interest index that grows with the log, and answers a joiner from it; without it, a join reads
   * the whole log into a new index (2026-12-18: that grew a join with the network).
   */
  feed: (() => readonly Rec[]) | null = null;
  private interests: Interests | null = null;
  /**
   * The shortest administration-change delay a join's door admits, as the arrival door's: a peer
   * run for a test party admits the short delays its officers propose (2026-12-18: an officer
   * joining after another was added set the change aside at its join).
   */
  adminDelayMs: number | undefined = undefined;
  private readonly waiting = new Map<string, Waiting>();
  /** A member's fetches waiting on the officer's answer, by nonce. */
  private readonly fetching = new Map<string, (answer: Body) => void>();
  /**
   * What the cadre's files say, read from disk once and kept in step with each write: every file
   * here is written once and never changed, and this peer is the only writer. Reading the
   * directory on every push made a push cost grow with the members (2026-12-17, the network bench).
   */
  private book: Book | null = null;
  /** Who a push hands records to, made from the book once and kept in step with each write. */
  private roster: Roster | null = null;

  constructor(
    private readonly dir: string,
    private readonly storage: StorageBox,
    /** The concepts a joining peer takes; an officer sends only these. */
    private readonly shared: () => Concepts,
    private readonly now: () => number = Date.now,
  ) {}

  /** A file this peer just wrote, entered in the book and the roster. */
  private noted(change: (book: Book) => void, parties: readonly string[]): void {
    if (this.book) change(this.book);
    if (this.roster) for (const p of parties) this.place(this.roster, p);
  }

  private write(path: string, x: unknown): boolean {
    mkdirSync(join(path, '..'), { recursive: true, mode: 0o700 });
    try {
      writeFileSync(path, `${JSON.stringify(x)}\n`, { mode: 0o600, flag: 'wx' });
      return true;
    } catch (e) {
      if ((e as { code?: unknown }).code === 'EEXIST') return false;
      throw e;
    }
  }

  /** The cadre's files as they are on disk, read once. */
  private read(): Book {
    if (this.book) return this.book;
    const list = (path: string): string[] => {
      try {
        return readdirSync(path);
      } catch {
        return [];
      }
    };
    const json = (path: string): unknown => {
      try {
        return JSON.parse(readFileSync(path, 'utf8')) as unknown;
      } catch {
        return null;
      }
    };
    const book: Book = {
      members: new Map(),
      auditors: new Map(),
      joined: new Map(),
      officers: new Map(),
      byParty: new Map(),
      redeemed: new Map(),
    };
    for (const net of list(join(this.dir, 'members'))) {
      book.members.set(net, new Map());
      for (const f of list(join(this.dir, 'members', net))) {
        const x = json(join(this.dir, 'members', net, f));
        enter(book, net, f.replace(/\.json$/, ''), partyIn(x), passIn(x));
      }
    }
    for (const net of list(join(this.dir, 'auditors')))
      book.auditors.set(
        net,
        new Set(list(join(this.dir, 'auditors', net)).map((f) => f.replace(/\.json$/, ''))),
      );
    for (const f of list(join(this.dir, 'joined'))) {
      const x = json(join(this.dir, 'joined', f));
      book.joined.set(f.replace(/\.json$/, ''), partiesIn(x));
      book.officers.set(f.replace(/\.json$/, ''), officersIn(x));
    }
    this.book = book;
    return book;
  }

  /** The shared records' interest index, brought up to date from the feed. */
  private indexed(log: readonly Rec[], shared: Concepts): Interests {
    const fresh = this.feed?.() ?? [];
    if (this.interests === null) {
      // The first time, the whole log, then what was added since it was read.
      this.interests = new Interests().add(log.filter((x) => shared.admits(x)));
    }
    this.interests.add(fresh.filter((x) => shared.admits(x)));
    return this.interests;
  }

  /** The party a member of a network was admitted from, as this officer's peer wrote it. */
  memberParty(networkHash: string, user: string): string | null {
    if (!/^[0-9a-f]{32}$/.test(user)) return null;
    return this.read().members.get(networkHash)?.get(user) ?? null;
  }

  /** Whether this peer admitted `user` to any of its networks. */
  admitted(user: string): boolean {
    if (!/^[0-9a-f]{32}$/.test(user)) return false;
    return [...this.read().members.values()].some((m) => (m.get(user) ?? null) !== null);
  }

  /** The officers that admitted this peer to a network, as their admissions named them. */
  joinedOfficers(networkHash: string): string[] {
    return [...(this.read().officers.get(networkHash) ?? [])];
  }

  /** The officer parties a voter was admitted to a network through, first join first. */
  joinedThrough(networkHash: string): string[] {
    return [...(this.read().joined.get(networkHash) ?? [])];
  }

  /**
   * Every party this peer replicates with (plan 2.2, law C6): the members it admitted, on an
   * officer's peer, and the parties it was admitted through, on a member's.
   */
  parties(): string[] {
    return [...this.made().order].sort();
  }

  /** Whether this peer was admitted to a network through a party. */
  through(party: string): boolean {
    return [...this.read().joined.values()].some((ps) => ps.includes(party));
  }

  /** How many parties this peer replicates with, and the `i`th in the order first seen. */
  partyCount(): number {
    return this.made().order.length;
  }

  partyAt(i: number): string | undefined {
    return this.made().order[i];
  }

  /** The parties first seen after the first `n`, in the order they were first seen. */
  partiesSince(n: number): readonly string[] {
    return this.made().order.slice(n);
  }

  /**
   * The members this peer admitted that receive their interest, by the party each was admitted
   * from: party to user id. A member that audits a network is left out, as it receives everything.
   */
  memberUsers(): ReadonlyMap<string, string> {
    return this.made().users;
  }

  /** The parties a member receives its interest at: the inverse of `memberUsers`. */
  partiesOf(user: string): ReadonlySet<string> {
    return this.made().partiesOf.get(user) ?? NONE;
  }

  /** The parties that receive every shared record: those with no entry in `memberUsers`. */
  wide(): ReadonlySet<string> {
    return this.made().wide;
  }

  private made(): Roster {
    if (this.roster) return this.roster;
    const roster: Roster = {
      order: [],
      users: new Map(),
      partiesOf: new Map(),
      wide: new Set(),
    };
    const book = this.read();
    for (const held of book.members.values())
      for (const party of held.values()) if (party !== null) this.place(roster, party);
    for (const through of book.joined.values())
      for (const party of through) this.place(roster, party);
    this.roster = roster;
    return roster;
  }

  /**
   * Enters a party in the roster, or enters it again after a write: its user is the member of the
   * last network, in the book's order, admitted from it and not auditing, as `memberUsers` read
   * the directory before the roster kept it.
   */
  private place(roster: Roster, party: string): void {
    if (!roster.wide.has(party) && !roster.users.has(party)) roster.order.push(party);
    let user: string | undefined;
    for (const [net, u] of this.read().byParty.get(party) ?? []) if (!this.audits(net, u)) user = u;
    const was = roster.users.get(party);
    if (was !== undefined && was !== user) roster.partiesOf.get(was)?.delete(party);
    if (user === undefined) {
      roster.users.delete(party);
      roster.wide.add(party);
      return;
    }
    roster.wide.delete(party);
    roster.users.set(party, user);
    const of = roster.partiesOf.get(user) ?? new Set<string>();
    roster.partiesOf.set(user, of.add(party));
  }

  /** Whether a member asked to audit a network: it receives every shared record. */
  audits(networkHash: string, user: string): boolean {
    return this.read().auditors.get(networkHash)?.has(user) ?? false;
  }

  /** Whether this peer admitted members of its own: an officer's peer, the hub the others reach. */
  hosts(): boolean {
    return [...this.read().members.values()].some((m) => m.size > 0);
  }

  /** A new pass for a network, held by this peer: a voter's by default, or one of `uses` uses. */
  mint(
    networkHash: string,
    uses: number = VOTER_INVITE_USES,
    lifetimeMs: number = VOTER_INVITE_LIFETIME_MS,
  ): {
    readonly key: string;
    readonly secret: string;
    readonly expiresAt: number;
    readonly uses: number;
  } {
    const secret = generateSigningKey();
    const passKey = bytesToHex(signingPublicKey(secret));
    const pass: Pass = {
      networkHash,
      key: passKey,
      expiresAt: this.now() + lifetimeMs,
      uses,
    };
    this.write(join(this.dir, 'invites', `${passKey}.json`), pass);
    const out = {
      key: passKey,
      secret: bytesToHex(secret),
      expiresAt: pass.expiresAt,
      uses: pass.uses,
    };
    secret.fill(0);
    return out;
  }

  private pass(passKey: string): Pass | null {
    if (!/^[0-9a-f]{64}$/.test(passKey)) return null;
    try {
      return JSON.parse(readFileSync(join(this.dir, 'invites', `${passKey}.json`), 'utf8')) as Pass;
    } catch {
      return null;
    }
  }

  private members(networkHash: string): ReadonlyMap<string, string | null> {
    return this.read().members.get(networkHash) ?? new Map();
  }

  /** Takes a join message, if `r` is one; a record of a network is not taken. */
  async take(r: Rec): Promise<boolean> {
    if (r.concept === JOIN_REQUEST) {
      // The request is acknowledged as it arrives; the transfer and the answer follow it. The joiner
      // waits for the answer under its own deadline, and an acknowledgement held for the whole
      // transfer read as unreachable once the transfer passed the relay's ten seconds, though the
      // officer admitted the joiner (2026-12-18, four officers at 1,359 voters).
      void this.admit(r).catch(() => undefined);
      return true;
    }
    if (r.concept === FETCH_REQUEST) {
      await this.serveFetch(r);
      return true;
    }
    if (r.concept === FETCH_ANSWER) {
      this.fetching.get(String(bodyOf(r).nonce))?.(bodyOf(r));
      return true;
    }
    if (r.concept === JOIN_ANSWER) {
      const b = bodyOf(r);
      const w = this.waiting.get(String(b.networkHash));
      if (w && w.nonce === b.nonce) w.answer?.(b);
      return true;
    }
    const w = this.joiningFor(r);
    if (w) {
      // While a join waits, every arrival is part of what the officer's peer sends for it; a
      // bundle carries several records in one courier message.
      for (const x of bundleRecords(r) ?? [r]) w.received.set(x.id, x);
      return true;
    }
    return false;
  }

  private joiningFor(r: Rec): Waiting | undefined {
    // While a join waits, every arrival is part of what the officer's peer sends for it.
    return this.waiting.size === 1 ? [...this.waiting.values()][0] : undefined;
  }

  /** The officer's side: admits a request whose pass this peer holds, and sends the network. */
  private async admit(r: Rec): Promise<void> {
    const b = bodyOf(r);
    const networkHash = String(b.networkHash);
    const to = String(b.party);
    const nonce = typeof b.nonce === 'string' ? b.nonce : '';
    const answer = async (x: Body): Promise<void> => {
      await this.courier?.send(
        to,
        record({
          concept: JOIN_ANSWER,
          author: 'cadre',
          stamp: this.now(),
          entity: `join/${networkHash}`,
          body: { networkHash, nonce, ...x },
        }),
      );
    };
    const passKey = r.author.startsWith('join-pass/') ? r.author.slice('join-pass/'.length) : '';
    const pass = this.pass(passKey);
    const dir = new Directory();
    if (pass) dir.add(r.author, passKey, 'person');
    if (!pass || pass.networkHash !== networkHash || signatureRefusal(dir, r) !== null)
      return answer({ refused: 'invitation-invalid' });
    if (pass.expiresAt <= this.now()) return answer({ refused: 'invitation-expired' });
    const user = String(b.user);
    if (!/^[0-9a-f]{32}$/.test(user)) return answer({ refused: 'invitation-invalid' });
    const held = this.members(networkHash);
    let via: 'redeemed' | 'already-member' = 'already-member';
    if (!held.has(user)) {
      // A pass's uses are the members it admitted, not every member of the network: a network
      // grows past one pass's uses with the next pass the officer mints (2026-12-17; before, no
      // pass admitted anyone once the network held `VOTER_INVITE_USES` members).
      if ((this.read().redeemed.get(passKey) ?? 0) >= pass.uses)
        return answer({ refused: 'invitation-used' });
      if (
        this.write(join(this.dir, 'members', networkHash, `${user}.json`), {
          user,
          pass: passKey,
          party: to,
          at: this.now(),
        })
      )
        this.noted((b) => enter(b, networkHash, user, to, passKey), [to]);
      via = 'redeemed';
    }
    const shared = this.shared();
    // The joiner receives its interest (ADR-0010, interest sets): every shared record but other
    // registrants' paperwork, unless a device signed a block or consent for them. The count and
    // digest are of that set, so a complete join is one that holds all the joiner is owed.
    // A member that asked to audit receives every shared record from then on.
    if (
      b.audit === true &&
      this.write(join(this.dir, 'auditors', networkHash, `${user}.json`), { user, at: this.now() })
    )
      this.noted(
        (bk) => {
          const a = bk.auditors.get(networkHash) ?? new Set<string>();
          a.add(user);
          bk.auditors.set(networkHash, a);
        },
        [this.memberParty(networkHash, user) ?? to],
      );
    const log = await this.storage.log();
    // Every shared record, read only where it is used: an auditor's set, or a cadre with no feed.
    const all = (): Rec[] => log.filter((x) => shared.admits(x));
    const records = this.audits(networkHash, user)
      ? all()
      : this.feed
        ? this.indexed(log, shared).owed(user)
        : forMember(user, PenLog.of(log), all());
    // A joiner that already holds the whole set asks for nothing; any other asks again and is sent
    // the set, which it merges by id. The summary is a count and digest, never a growing id list.
    const haveCount = typeof b.haveCount === 'number' ? b.haveCount : -1;
    const haveDigest = typeof b.haveDigest === 'string' ? b.haveDigest : '';
    const complete = haveCount === records.length && haveDigest === digestOf(records);
    // A joiner holding part of the set sends a summary by range, and only the ranges that differ
    // travel; with no summary, the whole set does.
    const ranges = parseRanges(b.haveRanges);
    const missing = complete ? [] : ranges ? differing(records, ranges) : records;
    let delivered = true;
    for (const batch of bundled(missing, { stamp: this.now(), entity: `join/${networkHash}` })) {
      if ((await this.courier?.send(to, batch.wire)) !== 'delivered') {
        delivered = false;
        break;
      }
    }
    if (delivered)
      this.onSynced?.(
        to,
        records.map((x) => x.id),
      );
    // The count and digest let the joiner check it holds the whole shared log, not only the part
    // that arrived first, and ask again for what is missing.
    const officer = this.me?.() ?? null;
    await answer({
      admitted: via,
      count: records.length,
      digest: digestOf(records),
      ...(officer === null ? {} : { officer }),
    });
  }

  /**
   * The officer's side of a fetch: the counted records of one election the member lacks, by the
   * ranges it summarised, each after the paperwork its door checks a device's signature against,
   * then the count and digest of the whole counted set. The request carries no key, so it is
   * answered only to the party this peer admitted that member from, never to a party it names, and
   * a member that holds the whole set is sent nothing but the answer: an ask in another's name
   * costs that member one message.
   */
  private async serveFetch(r: Rec): Promise<void> {
    const b = bodyOf(r);
    const networkHash = String(b.networkHash);
    const user = String(b.user);
    const election = String(b.election);
    const to = this.memberParty(networkHash, user);
    if (to === null || !this.hosts()) return;
    const shared = this.shared();
    const log = PenLog.of((await this.storage.log()).filter((x) => shared.admits(x)));
    const { counted, records } = countSetOf(log, election);
    const haveCount = typeof b.haveCount === 'number' ? b.haveCount : -1;
    const haveDigest = typeof b.haveDigest === 'string' ? b.haveDigest : '';
    const complete = haveCount === counted.length && haveDigest === digestOf(counted);
    const ranges = parseRanges(b.haveRanges);
    const lacking = complete ? [] : ranges ? differing(counted, ranges) : counted;
    if (lacking.length > 0) {
      // The lacking records and their ancestors, in log order; an ancestor held merges by id.
      const signers = new Set(lacking.flatMap((x) => signedFor(x)));
      const want = new Set(lacking.map((x) => x.id));
      const send = records.filter(
        (x) => want.has(x.id) || (ownerOf(x, log)?.some((o) => signers.has(o)) ?? false),
      );
      for (const batch of bundled(send, { stamp: this.now(), entity: `fetch/${networkHash}` }))
        if ((await this.courier?.send(to, batch.wire)) !== 'delivered') break;
    }
    await this.courier?.send(
      to,
      record({
        concept: FETCH_ANSWER,
        author: 'cadre',
        stamp: this.now(),
        entity: `fetch/${networkHash}`,
        body: {
          networkHash,
          nonce: typeof b.nonce === 'string' ? b.nonce : '',
          count: counted.length,
          digest: digestOf(counted),
        },
      }),
    );
  }

  /**
   * A member's side of a fetch: asks the officers it joined through for an election's counted
   * records it lacks, and waits until what it holds matches the count and digest an officer
   * answers, asking again for what is short. The records arrive as any pushed record does, through
   * the arrival door. `held` reads what this peer holds now. Answers whether it holds the set.
   */
  async fetch(
    networkHash: string,
    user: string,
    election: string,
    held: () => Promise<PenLog>,
    budgetMs: number,
  ): Promise<boolean> {
    const courier = this.courier;
    if (!courier) return false;
    const parties = this.joinedThrough(networkHash);
    if (parties.length === 0) return false;
    const deadline = Date.now() + budgetMs;
    let last: Body = {};
    for (let round = 0; round < FETCH_ROUNDS; round++) {
      const mine = countSetOf(await held(), election).counted;
      if (
        typeof last.count === 'number' &&
        mine.length === last.count &&
        digestOf(mine) === last.digest
      )
        return true;
      const remaining = deadline - Date.now();
      if (remaining <= 0) return false;
      const nonce = bytesToHex(randomBytes(8));
      const size = typeof last.count === 'number' ? last.count : mine.length;
      const request = record({
        concept: FETCH_REQUEST,
        author: 'cadre',
        stamp: this.now(),
        entity: `fetch/${networkHash}/${user}`,
        body: {
          networkHash,
          user,
          election,
          nonce,
          haveCount: mine.length,
          haveDigest: digestOf(mine),
          ...(mine.length > 0 ? { haveRanges: rangesOf(mine, widthFor(size)) } : {}),
        },
      });
      let timer: ReturnType<typeof setTimeout> | undefined;
      const answered = new Promise<Body>((resolve) => {
        this.fetching.set(nonce, resolve);
      });
      try {
        let sent = false;
        for (const p of parties) if ((await courier.send(p, request)) === 'delivered') sent = true;
        if (!sent) return false;
        last = await Promise.race([
          answered,
          new Promise<Body>((resolve) => {
            timer = setTimeout(() => resolve({}), remaining);
          }),
        ]);
      } finally {
        if (timer !== undefined) clearTimeout(timer);
        this.fetching.delete(nonce);
      }
      if (typeof last.count !== 'number') return false;
    }
    const mine = countSetOf(await held(), election).counted;
    return mine.length === last.count && digestOf(mine) === last.digest;
  }

  /**
   * The voter's side: asks the code's members to admit `user`, waits for the network, checks it
   * holds every shared record the officer reports (count and digest) and its founding records
   * against the code's digest, asks again for any it lacks, and stores what holds.
   */
  async join(
    code: JoinCode,
    user: string,
    admissionMs: number,
    opts: { readonly audit?: boolean } = {},
  ): Promise<Joined> {
    const courier = this.courier;
    if (!courier) return { ok: false, reason: 'not-reachable' };
    if (this.waiting.size > 0) return { ok: false, reason: 'busy' };
    const received = new Map<string, Rec>();
    const waiting: Waiting = { received, nonce: '', answer: null };
    const deadline = Date.now() + admissionMs;
    const began = performance.now();
    this.waiting.set(code.networkHash, waiting);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const signer = new Signer(
        passHolder(code.invitation.key),
        'person',
        hexToBytes(code.invitation.secret),
      );
      const shared = this.shared();
      let complete = false;
      let last: Body = { refused: 'admission-timeout' };
      // A retried request finds the member already written by the first round; the join was still
      // redeemed by this code, so keep the first answer's word for it.
      let redeemed = false;
      const officers = new Set<string>();
      for (let round = 0; round < JOIN_ROUNDS; round++) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) break;
        const nonce = bytesToHex(randomBytes(8));
        waiting.nonce = nonce;
        const mine = [...received.values()].filter((x) => shared.admits(x));
        // From the second round on, the officer's count sizes the ranges.
        const size = typeof last.count === 'number' ? last.count : mine.length;
        const request = signer.sign(
          record({
            concept: JOIN_REQUEST,
            author: signer.name,
            stamp: this.now(),
            entity: `join/${code.networkHash}/${user}`,
            body: {
              networkHash: code.networkHash,
              party: courier.party,
              user,
              nonce,
              ...(opts.audit === true ? { audit: true } : {}),
              haveCount: mine.length,
              haveDigest: digestOf(mine),
              ...(mine.length > 0 ? { haveRanges: rangesOf(mine, widthFor(size)) } : {}),
            },
          }),
        );
        const answered = new Promise<Body>((r) => {
          waiting.answer = r;
        });
        let sent = false;
        for (const m of code.members)
          if ((await courier.send(partyOf(m), request)) === 'delivered') sent = true;
        if (!sent) return { ok: false, reason: 'not-reachable' };
        last = await Promise.race([
          answered,
          new Promise<Body>((r) => {
            timer = setTimeout(() => r({ refused: 'admission-timeout' }), remaining);
          }),
        ]);
        if (timer !== undefined) {
          clearTimeout(timer);
          timer = undefined;
        }
        waiting.answer = null;
        if (typeof last.refused === 'string') return { ok: false, reason: last.refused };
        if (last.admitted === 'redeemed') redeemed = true;
        if (typeof last.officer === 'string' && /^[0-9a-f]{32}$/.test(last.officer))
          officers.add(last.officer);
        const now = [...received.values()].filter((x) => shared.admits(x));
        if (now.length === last.count && digestOf(now) === last.digest) {
          complete = true;
          break;
        }
      }
      if (!complete) return { ok: false, reason: 'incomplete' };
      const transferred = performance.now();
      const records = [...received.values()].filter((x) => shared.admits(x)).sort(canonical);
      const founding = foundingOf(records, code.network);
      if (founding.length === 0 || digestOf(founding) !== code.digest)
        return { ok: false, reason: 'anchor-mismatch' };
      const directory = new Directory();
      const add = (name: string, k: string): void => {
        try {
          directory.add(name, k, 'person');
        } catch {
          // a second key for a name comes with the users verbs
        }
      };
      add(code.founder.user, code.founder.key);
      for (const x of records)
        if (x.concept === key(USER_KEY)) add(String(bodyOf(x).user), String(bodyOf(x).key));
        // Whoever holds an invitation's key may answer it. Without these keys the door set every
        // officer's acceptance aside, and each change that seats an officer waited for one, checked
        // again at every later record (2026-12-30).
        else if (x.concept === key(INVITATION)) {
          const k = String(bodyOf(x).inviteKey);
          add(inviteeOf(k), k);
        }
      // Appends are timed apart from the door's checks, for the join timing below.
      const timed = { appendMs: 0 };
      const s = this.storage;
      const storage: StorageBox = {
        log: (asOf) => s.log(asOf),
        view: (v, asOf) => s.view(v, asOf),
        quarantine: (x, why) => s.quarantine(x, why),
        quarantined: () => s.quarantined(),
        append: async (x) => {
          const t0 = performance.now();
          try {
            return await s.append(x);
          } finally {
            timed.appendMs += performance.now() - t0;
          }
        },
      };
      const door = new Door(storage, {
        concepts: this.shared(),
        directory,
        ...(this.adminDelayMs === undefined ? {} : { adminDelayMs: this.adminDelayMs }),
      });
      const doorBegan = performance.now();
      await door.arriveMany(records);
      const doorMs = performance.now() - doorBegan;
      const measured = {
        records: records.length,
        transferMs: transferred - began,
        doorMs: doorMs - timed.appendMs,
        appendMs: timed.appendMs,
      };
      const log = PenLog.of(await this.storage.log());
      if (!founding.every((x) => log.get(x.id))) return { ok: false, reason: 'anchor-mismatch' };
      const unstored = records.filter((x) => !log.get(x.id));
      if (unstored.length > 0) await this.onUnstored?.(unstored);
      timing({ ...measured, joinMs: performance.now() - began });
      // Where the voter's later requests go: the parties it was admitted through.
      const through = code.members.map(partyOf);
      const by = [...officers];
      if (
        this.write(join(this.dir, 'joined', `${code.networkHash}.json`), {
          parties: through,
          officers: by,
        })
      )
        this.noted((bk) => {
          bk.joined.set(code.networkHash, through);
          bk.officers.set(code.networkHash, by);
        }, through);
      // The one party that sent these holds them. A voter's first push sent the officer the whole
      // network back, which every officer's door then checked again (2026-12-30).
      if (through.length === 1 && through[0] !== undefined)
        this.onSynced?.(
          through[0],
          records.map((x) => x.id),
        );
      return {
        ok: true,
        outcome: 'joined',
        admittedVia: redeemed ? 'redeemed' : 'already-member',
      };
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      this.waiting.delete(code.networkHash);
    }
  }
}
