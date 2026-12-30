/**
 * Which blocks count, kept up to date as records arrive (ADR-0005, amendment of 2026-12-30).
 *
 * `countable.ts` `judgeBlocks` reads every block, consent, stamp and device of an election. An
 * officer's peer asked it after every few votes, so the time a voter waited to hear that its vote
 * counts grew with the votes already cast. This index holds the same facts by block and by voter,
 * and judges again only what a new record can change: the blocks it names, and the blocks that share
 * a voter with them, directly or through others. `judgeBlocks` stays the definition: the law test
 * compares the two after every batch, over records in any order.
 *
 * It only takes records in (law K3), and its answer is a function of the set it holds.
 *
 * @module
 */

import { targets, type Attestation, type Rec } from '@cosys/meta';

import {
  ASSOCIATION,
  RETRACTION,
  VOTE_BLOCK,
  VOTE_BLOCK_VOTER,
  WITNESS_STAMP,
  key,
} from '../concepts';
import { userIdOf } from '../governance/found';
import type { BlockBody } from './count';
import type { BlockState } from './countable';
import type { ElectionBody } from './election';
import { witnessedFrom, type BlockStampBody, type StampBody } from './witness';

interface Device {
  readonly association: string;
  readonly user: string;
}

/** What is held about one block id: its consents and stamps may arrive before it. */
interface Entry {
  block: Rec<BlockBody> | null;
  /** Who signed a consent for each voter. */
  readonly signers: Map<string, Set<string>>;
  readonly stamps: Attestation[];
}

/** One election's judgement, brought up to date on each read. */
interface Judgement {
  /** What the states were worked out under: another election body or close judges all again. */
  readonly under: string;
  readonly states: Map<string, { readonly state: BlockState; readonly at: number | null }>;
  /** Blocks something new was held about since the last read. */
  readonly dirty: Set<string>;
}

const at2 = (a: string, b: string): string => `${a}\u0000${b}`;

function push<V>(m: Map<string, V[]>, k: string, v: V): void {
  const had = m.get(k);
  if (had) had.push(v);
  else m.set(k, [v]);
}

export class BlockIndex {
  private readonly taken = new Set<string>();
  private readonly entries = new Map<string, Entry>();
  private readonly byElection = new Map<string, string[]>();
  /** Block ids by `<ballot>\0<voter>`, over every election. */
  private readonly byVoter = new Map<string, string[]>();
  /** Block ids by registrant, on any ballot: what a change to its devices can move. */
  private readonly ofRegistrant = new Map<string, string[]>();
  private readonly devices = new Map<string, Device[]>();
  private readonly registrantOf = new Map<string, string>();
  /** When each association was removed, by the earliest removal. */
  private readonly until = new Map<string, number>();
  /** Retractions whose target is not held yet, by that target. */
  private readonly early = new Map<string, Rec[]>();
  /** The stamps on an event of an election, by `<election>\0<event>`. */
  private readonly events = new Map<string, Attestation[]>();
  /** The blocks each TSA has stamped, and those of each election it has not, once asked. */
  private readonly unstamped = new Map<string, Set<string>>();
  private readonly judged = new Map<string, Judgement>();

  /** Takes records in; one it holds already changes nothing. */
  add(records: Iterable<Rec>): this {
    for (const r of records) {
      const take = TAKES[r.concept];
      if (!take || this.taken.has(r.id)) continue;
      this.taken.add(r.id);
      take(this, r);
    }
    return this;
  }

  /** Whether an officer holds this voter's consent to this block. */
  consented(election: string, block: string, voter: string): boolean {
    const e = this.entries.get(block);
    return e?.block?.body.election === election && e.signers.has(voter);
  }

  /** When the election's TSAs witnessed an event of it, or null. */
  witnessedAt(election: ElectionBody, id: string, event: StampBody['event']): number | null {
    return witnessedFrom(election, this.events.get(at2(id, event)) ?? []);
  }

  /** Whether `tsa` has stamped an event of an election. */
  stamped(id: string, event: StampBody['event'], tsa: string): boolean {
    return (this.events.get(at2(id, event)) ?? []).some((s) => s.by === tsa);
  }

  /** A block's state, as `judgeBlocks` gives it over every record taken; undefined if not held. */
  state(election: ElectionBody, id: string, block: string): BlockState | undefined {
    return this.judge(election, id).states.get(block)?.state;
  }

  /** Whether a voter is in a block that counts on this ballot. */
  counted(election: ElectionBody, id: string, ballot: string, voter: string): boolean {
    const { states } = this.judge(election, id);
    return (this.byVoter.get(at2(ballot, voter)) ?? []).some(
      (b) => states.get(b)?.state === 'counts',
    );
  }

  /** The whole blocks of an election that `tsa` has not stamped, by their stamp then id. */
  toStamp(id: string, tsa: string): string[] {
    const k = at2(id, tsa);
    let left = this.unstamped.get(k);
    if (!left) {
      left = new Set(
        (this.byElection.get(id) ?? []).filter(
          (b) => !this.entries.get(b)?.stamps.some((s) => s.by === tsa),
        ),
      );
      this.unstamped.set(k, left);
    }
    return [...left]
      .map((b) => this.entries.get(b)?.block)
      .filter((b): b is Rec<BlockBody> => !!b && this.whole(b, Infinity))
      .sort((a, b) => a.stamp - b.stamp || (a.id < b.id ? -1 : 1))
      .map((b) => b.id);
  }

  private entry(block: string): Entry {
    let e = this.entries.get(block);
    if (!e) this.entries.set(block, (e = { block: null, signers: new Map(), stamps: [] }));
    return e;
  }

  private touch(block: string): void {
    const election = this.entries.get(block)?.block?.body.election;
    if (election !== undefined) this.judged.get(election)?.dirty.add(block);
  }

  private touchRegistrant(registrant: string): void {
    for (const b of this.ofRegistrant.get(registrant) ?? []) this.touch(b);
  }

  takeBlock(r: Rec): void {
    const block = r as Rec<BlockBody>;
    const { election, ballot, voters } = block.body;
    const e = this.entry(r.id);
    e.block = block;
    push(this.byElection, election, r.id);
    for (const v of new Set(voters)) {
      push(this.byVoter, at2(ballot, v), r.id);
      push(this.ofRegistrant, v, r.id);
    }
    for (const [k, left] of this.unstamped) {
      const [of, tsa] = k.split('\u0000');
      if (of === election && !e.stamps.some((s) => s.by === tsa)) left.add(r.id);
    }
    this.touch(r.id);
  }

  takeConsent(r: Rec): void {
    const { block, voter } = r.body as { block: string; voter: string };
    const { signers } = this.entry(block);
    const by = signers.get(voter);
    if (by) by.add(r.author);
    else signers.set(voter, new Set([r.author]));
    this.touch(block);
  }

  takeStamp(r: Rec): void {
    const b = r.body as StampBody | BlockStampBody;
    const s = { by: r.author, at: b.at };
    for (const t of new Set(targets(r, 'seals'))) {
      if (b.event !== 'block') {
        push(this.events, at2(t, b.event), s);
        continue;
      }
      const e = this.entry(t);
      e.stamps.push(s);
      if (e.block) this.unstamped.get(at2(e.block.body.election, r.author))?.delete(t);
      this.touch(t);
    }
  }

  takeAssociation(r: Rec): void {
    const { registrant, deviceKey } = r.body as { registrant: string; deviceKey: string };
    push(this.devices, registrant, { association: r.id, user: userIdOf(deviceKey) });
    this.registrantOf.set(r.id, registrant);
    if (targets(r, 'supersedes').length > 0) this.remove(r);
    for (const x of this.early.get(r.id) ?? []) this.remove(x);
    this.early.delete(r.id);
    this.touchRegistrant(registrant);
  }

  takeRetraction(r: Rec): void {
    const [t] = targets(r, 'retracts');
    if (t === undefined) return;
    // Only an association's retraction removes a device; one not held yet may still be one.
    if (this.registrantOf.has(t)) this.remove(r);
    else push(this.early, t, r);
  }

  private remove(r: Rec): void {
    for (const t of [...targets(r, 'retracts'), ...targets(r, 'supersedes')]) {
      this.until.set(t, Math.min(this.until.get(t) ?? Infinity, r.stamp));
      const registrant = this.registrantOf.get(t);
      if (registrant !== undefined) this.touchRegistrant(registrant);
    }
  }

  /** `countable.ts` `wholeness`, of one block. */
  private whole(block: Rec<BlockBody>, at: number): boolean {
    const { votes, voters } = block.body;
    if (votes.length !== voters.length || new Set(voters).size !== voters.length) return false;
    const { signers } = this.entry(block.id);
    return voters.every((v) => {
      const by = signers.get(v);
      if (!by) return false;
      if (by.has(v)) return true;
      return (this.devices.get(v) ?? []).some((d) => {
        const until = this.until.get(d.association) ?? Infinity;
        return by.has(d.user) && (until === Infinity || until > at);
      });
    });
  }

  private judge(election: ElectionBody, id: string): Judgement {
    const cutoff = Math.min(
      this.witnessedAt(election, id, 'polls_closed') ?? election.castingCloses,
      election.castingCloses,
    );
    const { castingOpens, tsas, tsaNeed } = election;
    const under = JSON.stringify([cutoff, castingOpens, tsas, tsaNeed]);
    let j = this.judged.get(id);
    if (j?.under !== under) {
      j = { under, states: new Map(), dirty: new Set(this.byElection.get(id)) };
      this.judged.set(id, j);
    }
    const { states, dirty } = j;
    while (dirty.size > 0) {
      const [first] = dirty;
      // Which of two blocks with a voter in common counts depends on both, so a block is judged with
      // every block it shares a voter with, and those they share one with: itself, for most.
      const among = this.sharing(first as string);
      for (const b of among) dirty.delete(b.id);
      const counted = new Set<string>();
      const timed = among
        .map((block) => ({ block, at: witnessedFrom(election, this.entry(block.id).stamps) }))
        .sort(
          (a, b) => (a.at ?? Infinity) - (b.at ?? Infinity) || (a.block.id < b.block.id ? -1 : 1),
        );
      for (const { block, at } of timed) {
        const state = ((): BlockState => {
          if (!this.whole(block, at ?? Infinity)) return 'incomplete';
          if (at === null) return 'unwitnessed';
          if (at < castingOpens || at >= cutoff) return 'late';
          if (block.body.voters.some((v) => counted.has(v))) return 'void';
          for (const v of block.body.voters) counted.add(v);
          return 'counts';
        })();
        states.set(block.id, { state, at });
      }
    }
    return j;
  }

  /** A block and every block of its election and ballot linked to it by voters in common. */
  private sharing(block: string): Rec<BlockBody>[] {
    const out = new Map<string, Rec<BlockBody>>();
    const todo = [block];
    const voters = new Set<string>();
    for (let id = todo.pop(); id !== undefined; id = todo.pop()) {
      const b = this.entries.get(id)?.block;
      if (!b || out.has(id)) continue;
      out.set(id, b);
      for (const v of b.body.voters) {
        if (voters.has(v)) continue;
        voters.add(v);
        for (const x of this.byVoter.get(at2(b.body.ballot, v)) ?? [])
          if (this.entries.get(x)?.block?.body.election === b.body.election) todo.push(x);
      }
    }
    return [...out.values()];
  }
}

const TAKES: Readonly<Record<string, (ix: BlockIndex, r: Rec) => void>> = {
  [key(VOTE_BLOCK)]: (ix, r) => ix.takeBlock(r),
  [key(VOTE_BLOCK_VOTER)]: (ix, r) => ix.takeConsent(r),
  [key(WITNESS_STAMP)]: (ix, r) => ix.takeStamp(r),
  [key(ASSOCIATION)]: (ix, r) => ix.takeAssociation(r),
  [key(RETRACTION)]: (ix, r) => ix.takeRetraction(r),
};
