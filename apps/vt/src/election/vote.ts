/**
 * The vote on the voter's own devices (ADR-0005; laws T2 to T9).
 *
 * Every version is a draft that stays on the voter's devices. A new draft strikes the live one; no
 * draft is ever erased. Drafts close at the election's witnessed `drafts_close` time: when a device
 * sees enough TSA stamps, it fixes the drafts it holds (the cut), and from then on writes no draft and
 * counts none outside the cut. The final vote is the live draft at the close, made into a fresh
 * record that names no draft, and it is the only thing that leaves the device.
 *
 * @module
 */

import {
  PenLog,
  live,
  sealCounts,
  type Close,
  type Concept,
  type PenLog as Log,
  type Rec,
} from '@cosys/meta';

import { FINAL_VOTE, key, voteDraft } from '../concepts';
import { record } from '../records';
import { draftWindow, tsaRule, type ElectionBody } from './election';
import { sealVote } from './keys';
import { attestations } from './witness';

export interface DraftBody {
  readonly choice: string;
}

export interface FinalBody {
  readonly election: string;
  readonly ballot: string;
  /** The choice sealed to the election key (`sealVote`): no one reads it until k shares are released. */
  readonly sealed: string;
}

/** One voter's device: its private log of drafts, and the close once it has seen one. */
export class VoterDevice {
  private log: Log = PenLog.empty();
  private close: Close | undefined;
  private readonly concept: Concept;

  constructor(
    readonly voter: string,
    readonly election: ElectionBody,
    readonly electionId: string,
  ) {
    this.concept = voteDraft(draftWindow(election));
  }

  private entity(ballot: string): string {
    return `${this.electionId}/${ballot}`;
  }

  /** The live draft on a ballot, or `null`. */
  liveDraft(ballot: string): Rec<DraftBody> | null {
    return live(
      this.log,
      this.concept,
      key(this.concept),
      this.entity(ballot),
      this.close,
    ) as Rec<DraftBody> | null;
  }

  /** Writes a draft. A second draft on a ballot strikes the live one (T2). Refused once closed (T3). */
  draft(ballot: string, choice: string, at: number): Rec<DraftBody> {
    if (this.closed()) throw new Error('drafts are closed: the TSAs have witnessed the close');
    const b = this.election.ballots.find((x) => x.id === ballot);
    if (!b) throw new Error(`no ballot ${ballot}`);
    if (!b.options.includes(choice))
      throw new Error(`${choice} is not an option of ballot ${ballot}`);
    const prev = this.liveDraft(ballot);
    if (prev && prev.stamp >= at)
      throw new Error('a new draft is stamped after the one it strikes');
    const r = record({
      concept: key(this.concept),
      author: this.voter,
      stamp: at,
      entity: this.entity(ballot),
      refs: prev ? [{ role: 'strikes', target: prev.id }] : [],
      body: { choice },
    });
    this.log = this.log.append(r);
    return r;
  }

  /** Every draft this device holds, struck ones included: nothing is erased. */
  drafts(): Rec<DraftBody>[] {
    return this.log.records().filter((r) => r.concept === key(this.concept)) as Rec<DraftBody>[];
  }

  /** Syncs drafts with another device of the same voter. Drafts travel only between them. */
  syncWith(other: VoterDevice): void {
    if (other.voter !== this.voter)
      throw new Error('drafts travel only between one voter’s own devices');
    const merged = this.log.merge(other.log);
    this.log = merged;
    other.log = merged;
  }

  /**
   * Reads the TSA stamps from the shared log. Once enough declared TSAs have stamped `drafts_close`,
   * the device fixes its cut: the drafts it holds now. Returns whether the drafts are closed.
   */
  observe(shared: Log): boolean {
    if (this.close) return true;
    const atts = attestations(shared, this.electionId, 'drafts_close');
    if (!sealCounts(tsaRule(this.election), atts).counts) return false;
    this.close = { attestations: atts, cut: this.drafts().map((r) => r.id) };
    return true;
  }

  closed(): boolean {
    return this.close !== undefined;
  }

  /**
   * The final vote on a ballot: the live draft at the close, sealed to the election key, as a fresh
   * record naming no draft (T8). The seal is fresh each time, so call it once per ballot.
   */
  finalVote(ballot: string, groupKey: string): Rec<FinalBody> | null {
    if (!this.close) return null;
    const v = this.liveDraft(ballot);
    if (!v) return null;
    return record({
      concept: key(FINAL_VOTE),
      author: this.voter,
      stamp: this.election.castingOpens,
      entity: `${this.electionId}/${ballot}`,
      body: {
        election: this.electionId,
        ballot,
        sealed: sealVote(groupKey, this.electionId, ballot, v.body.choice),
      },
    });
  }
}
