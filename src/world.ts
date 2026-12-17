/**
 * An in-process world of parties, for scripts and tests: officers, voters and TSAs, each with its own
 * storage box and courier box (ADR-0010 §1), and each voter with a private device for drafts
 * (ADR-0005).
 *
 * A party writes a shared record to its own store and sends it to every other party: by hand when
 * the other is online, into its mailbox when it is not. `settle` is the internal step: every party
 * takes what was handed to it and empties its mailbox. Each record that arrives goes through the
 * party's `Door` (plan 1.3, ADR-0002): validated against what the party holds (`src/validation.ts`),
 * then appended, quarantined with the reason (kept and read by no view), or kept waiting for the
 * election or record it names. Every party holds its own Ed25519 key, and the world's directory lists
 * each public key with its kind, person or agent (plan 1.5). `publish` signs with the author's key
 * and runs the same checks against the author's own store before anything is written or sent.
 * The pool is ephemeral: final votes wait in memory, never in a store (law B5), until pools form from
 * all of them at once.
 *
 * The boxes are main's (`src/boxes/`): `memoryStorage` unless a test or `--store` names another,
 * and one `MemoryHub` the parties meet at. A courier address is 8 to 128 letters and digits, so each
 * party's address is derived from its name; records name the party, never the address.
 *
 * @module
 */

import { PenLog, type Rec } from '@cosys/meta';

import { MemoryHub, type CourierBox } from './boxes/courier';
import { memoryStorage, type StorageBox } from './boxes/storage';
import { sharedRegistry } from './concepts';
import { Door } from './door';
import type { ElectionBody } from './election/election';
import type { FinalBody } from './election/vote';
import { Keyholder } from './election/keys';
import { VoterDevice } from './election/vote';
import { sha256 } from './records';
import { ancestorsOf, countSetOf, signedFor, wants } from './interest';
import { Directory, Signer, signatureRefusal, type Signed } from './signing';
import { validate, type Doorway } from './validation';

export type Role = 'officer' | 'keyholder' | 'voter' | 'tsa';

/** A party as a script declares it. `agent: true` gives it an agent key (AGENTS.md rule 5). */
export interface PartySpec {
  readonly name: string;
  readonly role: Role;
  readonly agent?: boolean;
  /** An auditor: receives every shared record whatever its role (ADR-0010, interest sets). */
  readonly full?: boolean;
}

export interface Party {
  readonly name: string;
  readonly role: Role;
  /** Receives every shared record, as an officer does. */
  readonly full: boolean;
  readonly store: StorageBox;
  readonly courier: CourierBox;
  /** Every record the party takes from the courier enters its store by this door. */
  readonly door: Door;
  readonly signer: Signer;
}

/** Makes a party's store. `clock` is the world's time, for the quarantine's `at`. */
export type StorageFor = (party: string, clock: () => number) => StorageBox;

/** The courier address of a party: its name hashed, as the courier takes only letters and digits. */
export const addressOf = (name: string): string => sha256(`vt-world:${name}`).slice(0, 32);

export class World {
  readonly hub = new MemoryHub();
  private readonly parties = new Map<string, Party>();
  /** What each party was handed while online and has not yet taken. */
  private readonly handed = new Map<string, Rec[]>();
  /** Each party's held log, kept as it is added to, so a publish does not read the store again. */
  private readonly logs = new Map<string, PenLog>();
  /** Read-only snapshots of each party's log, dropped whenever the held log changes. */
  private readonly views = new Map<string, PenLog>();
  private readonly devices = new Map<string, VoterDevice>();
  /** Each keyholder's own DKG state per election: never in a store. */
  private readonly keyholders = new Map<string, Keyholder>();
  private readonly registry = sharedRegistry();
  /** What every party checks a record against: the shared concepts and the world's directory. */
  private readonly doorway: Doorway;
  /** Every party's public key and kind, as the network's founding declares them. */
  readonly directory = new Directory();
  /** The ancestors each party has been sent outside its interest, so each goes to it once. */
  private readonly sent = new Map<string, Set<string>>();
  /** Final votes handed to the pool, by election. Ephemeral: never written to a store. */
  readonly pool = new Map<string, Rec<FinalBody>[]>();
  /** The world's time: the stamp the next record gets unless a step names one. */
  now = 0;

  constructor(
    parties: readonly PartySpec[],
    storage: StorageFor = (_party, clock) => memoryStorage(clock),
    /** Loads a party's secret key, where it is kept outside the world; a fresh key otherwise. */
    secretOf: (party: string) => Uint8Array | undefined = () => undefined,
  ) {
    this.doorway = { concepts: this.registry, directory: this.directory };
    for (const p of parties) {
      if (this.parties.has(p.name)) throw new Error(`party ${p.name} named twice`);
      const handed: Rec[] = [];
      this.handed.set(p.name, handed);
      const secret = secretOf(p.name);
      const signer = secret
        ? new Signer(p.name, p.agent ? 'agent' : 'person', secret)
        : new Signer(p.name, p.agent ? 'agent' : 'person');
      this.directory.add(p.name, signer.key, signer.kind);
      const store = storage(p.name, () => this.now);
      this.parties.set(p.name, {
        name: p.name,
        role: p.role,
        full: p.full === true,
        signer,
        store,
        courier: this.hub.join(addressOf(p.name), (r) => void handed.push(r)),
        door: new Door(store, this.doorway),
      });
    }
  }

  party(name: string, role?: Role): Party {
    const p = this.parties.get(name);
    if (!p) throw new Error(`no party ${name}`);
    if (role && p.role !== role) throw new Error(`${name} is not a ${role}`);
    return p;
  }

  names(role?: Role): string[] {
    return [...this.parties.values()].filter((p) => !role || p.role === role).map((p) => p.name);
  }

  /** The record signed by its author's key. Refused for an agent on a reserved concept. */
  sign<B>(author: string, r: Rec<B>): Signed<B> {
    return this.party(author).signer.sign(r);
  }

  /** Why a record's signature does not hold, or `null` (plan 1.5). */
  signatureRefusal(r: Rec): string | null {
    return signatureRefusal(this.directory, r);
  }

  /** Why a record would be refused at any party, or `null`: the registry, then the signature. */
  refusal(r: Rec): string | null {
    return this.registry.refusal(r) ?? this.signatureRefusal(r);
  }

  /**
   * Signs a shared record, checks it as every replica will against the author's own store, then
   * writes it there and sends it to every other party. A record the author's store would not take,
   * or would keep waiting, is refused before anything is written or sent.
   */
  async publish(author: string, unsigned: Rec): Promise<void> {
    await this.publishSigned(author, this.sign(author, unsigned));
  }

  /**
   * Publishes from a party's device a record another key signed, checked and sent as `publish`
   * does: an invitee answers an invitation with the invitation key, whose holder the directory
   * names once the invitation is made.
   */
  /** A party's held log as an editable log, read from its store the first time it is needed. */
  private async held(p: Party): Promise<PenLog> {
    let held = this.logs.get(p.name);
    if (!held) {
      held = PenLog.editable(await p.store.log());
      this.logs.set(p.name, held);
    }
    return held;
  }

  async publishSigned(from: string, r: Signed): Promise<void> {
    const p = this.party(from);
    const held = await this.held(p);
    const v = validate(r, held, this.doorway);
    if (v !== 'valid') throw new Error(`refused: ${'refused' in v ? v.refused : v.pending}`);
    const out = await p.store.append(r);
    if (typeof out === 'object') throw new Error(`refused: another record holds id ${r.id}`);
    const log = held.append(r);
    this.logs.set(from, log);
    this.views.delete(from);
    // Each party receives what its interest names, and before a record a device signed, the
    // signing registrant's paperwork its door checks the signature against (ADR-0010, interest sets).
    const members = new Set(signedFor(r));
    const ancestors = members.size === 0 ? [] : ancestorsOf(r, log);
    for (const [other, o] of this.parties) {
      if (other === from || !wants(o, r, log, members)) continue;
      if (ancestors.length > 0) {
        const sent = this.sent.get(other) ?? new Set<string>();
        this.sent.set(other, sent);
        for (const a of ancestors) {
          // One it receives anyway has reached it; another goes once.
          if (sent.has(a.id) || wants(o, a, log)) continue;
          sent.add(a.id);
          await this.send(p, other, a);
        }
      }
      await this.send(p, other, r);
    }
  }

  private async send(p: Party, other: string, r: Rec): Promise<void> {
    const to = addressOf(other);
    if ((await p.courier.send(to, r)) === 'unreachable') {
      const left = await p.courier.deposit(to, r);
      if (left !== 'deposited') throw new Error(`refused: ${other}'s mailbox is full`);
    }
  }

  /**
   * A voter's recount reads every counted record of the election, which a voter does not receive
   * (interest sets, voter blocks): an officer sends it those it lacks, each after the paperwork its
   * door checks a signature against, and they arrive through its door as any record does. Answers
   * how many were sent; a party that receives every record is sent none.
   */
  async fetchCount(name: string, electionId: string): Promise<number> {
    const me = this.party(name);
    if (me.role === 'officer' || me.full === true) return 0;
    const officer = [...this.parties.values()].find((p) => p.role === 'officer');
    if (!officer) return 0;
    const held = await this.log(name);
    const { records } = countSetOf(await this.log(officer.name), electionId);
    const missing = records.filter((r) => !held.has(r.id));
    for (const r of missing) await this.send(officer, name, r);
    if (missing.length > 0) await this.settle();
    return missing.length;
  }

  /** The internal step: every party takes what was handed to it and empties its mailbox. */
  async settle(): Promise<void> {
    for (const p of this.parties.values()) {
      const handed = this.handed.get(p.name) ?? [];
      const arrived = [...handed.splice(0), ...(await p.courier.collect())];
      if (arrived.length > 0) await this.arrive(p, arrived);
    }
  }

  /** Records reach a party, through its door: appended, set aside with the reason, or kept waiting. */
  private async arrive(p: Party, records: readonly Rec[]): Promise<void> {
    const held = await this.held(p);
    await p.door.arriveMany(records, undefined, held);
    // The door appends into `held` in place, so any snapshot of it is stale after this call.
    this.views.delete(p.name);
  }

  /** A party's log as a read-only snapshot, replaced when the party's held log changes. */
  async log(name: string): Promise<PenLog> {
    const view = this.views.get(name);
    if (view) return view;
    const held = this.logs.get(name);
    const snapshot = held ? held.snapshot() : PenLog.of(await this.party(name).store.log());
    this.views.set(name, snapshot);
    return snapshot;
  }

  /** A voter's device for an election, made on first use. */
  device(voter: string, election: ElectionBody, electionId: string): VoterDevice {
    this.party(voter, 'voter');
    const k = `${voter}\u0000${electionId}`;
    let d = this.devices.get(k);
    if (!d) {
      d = new VoterDevice(voter, election, electionId);
      this.devices.set(k, d);
    }
    return d;
  }

  /** A keyholder's seat in an election, holding its DKG state, made on first use. */
  keyholder(name: string, election: ElectionBody, electionId: string): Keyholder {
    this.party(name, 'keyholder');
    const k = `${name}\u0000${electionId}`;
    let h = this.keyholders.get(k);
    if (!h) {
      h = new Keyholder(name, election, electionId);
      this.keyholders.set(k, h);
    }
    return h;
  }
}
