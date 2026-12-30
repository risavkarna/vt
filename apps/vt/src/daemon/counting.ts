/**
 * An officer's answer to a voter about its vote while voting is open (ADR-0005, amendments of
 * 2026-12-28 and 2026-12-30): whether the officer holds it, and whether it counts as things stand.
 *
 * Every answer is over everything the officer holds when it is asked. `BlockIndex` judges only what
 * is new since the last answer, so an answer costs no more late in an election than early. Before
 * 2026-12-30 each judgement read every vote held, and was reused for five times as long as it took:
 * both the reading and the reuse added to a voter's wait as votes were cast.
 *
 * @module
 */

import type { PenLog } from '@cosys/meta';

import type { BlockIndex } from '../election/block-index';
import type { BlockState } from '../election/countable';
import { electionIn, type ElectionBody } from '../election/election';

/** `unknown`: this officer does not hold the block with this voter's consent to it. */
export type VoteState = BlockState | 'unknown';

export class Counting {
  /** The elections read from the log last asked for: a log never changes, so neither do they. */
  private read: { readonly log: PenLog; readonly elections: Map<string, ElectionBody | null> } | null =
    null;

  constructor(
    private readonly log: () => Promise<PenLog>,
    private readonly index: () => Promise<BlockIndex>,
  ) {}

  /** The state of a voter's vote in a block. */
  async state(election: string, block: string, voter: string): Promise<VoteState> {
    const e = this.election(await this.log(), election);
    const index = await this.index();
    if (!e || !index.consented(election, block, voter)) return 'unknown';
    return index.state(e, election, block) ?? 'unknown';
  }

  /** Those of `voters` in a block that counts on this ballot. */
  async counted(election: string, ballot: string, voters: readonly string[]): Promise<string[]> {
    const e = this.election(await this.log(), election);
    const index = await this.index();
    return e ? voters.filter((v) => index.counted(e, election, ballot, v)) : [];
  }

  private election(log: PenLog, id: string): ElectionBody | null {
    if (this.read?.log !== log) this.read = { log, elections: new Map() };
    const { elections } = this.read;
    let e = elections.get(id);
    if (e === undefined) elections.set(id, (e = electionIn(log, id)));
    return e;
  }
}
