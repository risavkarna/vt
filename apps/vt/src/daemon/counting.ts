/**
 * An officer's answer to a voter about its vote while voting is open (ADR-0005, amendment of
 * 2026-12-28): whether the officer holds it, and whether it counts as things stand.
 *
 * Judging the blocks reads the election's blocks, consents and stamps, and many voters ask at once,
 * so one judgement serves every question for a short while: a quarter second, or longer when judging
 * takes longer, so it never takes more than a sixth of the officer's time.
 *
 * @module
 */

import type { PenLog } from '@cosys/meta';

import { VOTE_BLOCK_VOTER, key } from '../concepts';
import { judgeBlocks, type BlockState } from '../election/countable';
import { electionIn } from '../election/election';
import { witnessedAt } from '../election/witness';

/** `unknown`: this officer does not hold the block with this voter's consent to it. */
export type VoteState = BlockState | 'unknown';

interface Judgement {
  readonly until: number;
  readonly states: ReadonlyMap<string, BlockState>;
  /** `<block>\0<voter>` for every consent held. */
  readonly consents: ReadonlySet<string>;
  /** `<ballot>\0<voter>` for every voter of a block that counts. */
  readonly counted: ReadonlySet<string>;
}

const FRESH_MS = 250;

export class Counting {
  private readonly judged = new Map<string, Judgement>();

  constructor(
    private readonly log: () => Promise<PenLog>,
    private readonly now: () => number = Date.now,
  ) {}

  /** The state of a voter's vote in a block. */
  async state(election: string, block: string, voter: string): Promise<VoteState> {
    const j = await this.judge(election);
    if (!j?.consents.has(`${block}\u0000${voter}`)) return 'unknown';
    return j.states.get(block) ?? 'unknown';
  }

  /** Those of `voters` in a block that counts on this ballot. */
  async counted(election: string, ballot: string, voters: readonly string[]): Promise<string[]> {
    const j = await this.judge(election);
    return voters.filter((v) => j?.counted.has(`${ballot}\u0000${v}`));
  }

  private async judge(id: string): Promise<Judgement | null> {
    const had = this.judged.get(id);
    if (had && this.now() < had.until) return had;
    const log = await this.log();
    const e = electionIn(log, id);
    if (!e) return null;
    const began = this.now();
    const closed = witnessedAt(log, e, id, 'polls_closed') ?? e.castingCloses;
    const states = new Map<string, BlockState>();
    const counted = new Set<string>();
    for (const { block, state } of judgeBlocks(log, e, id, Math.min(closed, e.castingCloses))) {
      states.set(block.id, state);
      if (state === 'counts')
        for (const v of block.body.voters) counted.add(`${block.body.ballot}\u0000${v}`);
    }
    const consents = new Set<string>();
    for (const r of log.ofConcept(key(VOTE_BLOCK_VOTER))) {
      const b = r.body as { election: string; block: string; voter: string };
      if (b.election === id) consents.add(`${b.block}\u0000${b.voter}`);
    }
    const took = this.now() - began;
    const j = { until: this.now() + Math.max(FRESH_MS, took * 5), states, consents, counted };
    this.judged.set(id, j);
    return j;
  }
}
