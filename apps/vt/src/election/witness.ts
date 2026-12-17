/**
 * Witnessed times (ADR-0003): a TSA stamps an event of an election, and the event's time is the
 * need-th earliest stamp of distinct declared TSAs. The writer's clock never decides a deadline.
 *
 * @module
 */

import { sealCounts, targets, type Attestation, type PenLog, type Rec } from '@cosys/meta';

import { ELECTION_WITNESS, VOTE_BLOCK, WITNESS_STAMP, key } from '../concepts';
import { record } from '../records';
import { tsaRule, type ElectionBody } from './election';

export type WitnessedEvent = 'drafts_close' | 'polls_closed';

export interface StampBody {
  readonly event: WitnessedEvent;
  readonly at: number;
}

/** A TSA's stamp on an event of an election. */
export const stamp = (
  tsa: string,
  electionId: string,
  event: WitnessedEvent,
  at: number,
): Rec<StampBody> =>
  record({
    concept: key(WITNESS_STAMP),
    author: tsa,
    stamp: at,
    entity: `${electionId}/${event}`,
    refs: [{ role: 'seals', target: electionId }],
    body: { event, at },
  });

/** The stamps a log holds for an event, as attestations. */
export const attestations = (
  log: PenLog,
  electionId: string,
  event: WitnessedEvent,
): Attestation[] =>
  log
    .records()
    .filter(
      (r) =>
        r.concept === key(WITNESS_STAMP) &&
        targets(r, 'seals').includes(electionId) &&
        (r.body as StampBody).event === event,
    )
    .map((r) => ({ by: r.author, at: (r.body as StampBody).at }));

/** The witnessed time of an event, or `null` while too few declared TSAs have stamped it. */
export function witnessedAt(
  log: PenLog,
  election: ElectionBody,
  electionId: string,
  event: WitnessedEvent,
): number | null {
  const out = sealCounts(tsaRule(election), attestations(log, electionId, event));
  return out.counts && out.at !== undefined ? out.at : null;
}

/**
 * Block timestamps (the vote-integrity branch's `VoteBlockTimestamp`, here as witnessed stamps
 * on the block): a TSA's token for one committed block. The voter's page asks while the block
 * commits where its flow has one; the officer daemon's sweeper stamps blocks that have none
 * (its witness poll, `daemon/witness.ts`). Until a quorum of declared TSAs has stamped, the
 * block's time for tally purposes is its own stamp, as before.
 */
export interface BlockStampBody {
  readonly event: 'block';
  readonly at: number;
  readonly block: string;
}

/** A TSA's timestamp token for one block. */
export const stampBlock = (tsa: string, blockId: string, at: number): Rec<BlockStampBody> =>
  record({
    concept: key(WITNESS_STAMP),
    author: tsa,
    stamp: at,
    entity: `${blockId}/timestamp`,
    refs: [{ role: 'seals', target: blockId }],
    body: { event: 'block', at, block: blockId },
  });

/** The timestamp tokens a log holds for one block, as attestations. */
export const blockAttestations = (log: PenLog, blockId: string): Attestation[] =>
  log
    .records()
    .filter(
      (r) =>
        r.concept === key(WITNESS_STAMP) &&
        targets(r, 'seals').includes(blockId) &&
        (r.body as BlockStampBody).event === 'block',
    )
    .map((r) => ({ by: r.author, at: (r.body as BlockStampBody).at }));

/** The witnessed time of one block: need-th earliest token of distinct declared TSAs, or null. */
export function witnessedBlockAt(
  log: PenLog,
  election: ElectionBody,
  blockId: string,
): number | null {
  return witnessedFrom(election, blockAttestations(log, blockId));
}

/** A block's witnessed time from its tokens: need-th earliest of distinct declared TSAs, or null. */
function witnessedFrom(election: ElectionBody, tokens: readonly Attestation[]): number | null {
  const out = sealCounts(tsaRule(election), tokens);
  return out.counts && out.at !== undefined ? out.at : null;
}

/**
 * Every block's time at once: the block stamps are read in one pass over the log, so a tally over
 * many blocks costs one pass, not one per block. Each block's time is `blockTime`'s.
 */
export function blockTimes(log: PenLog, election: ElectionBody): (block: Rec) => number {
  const stamps = new Map<string, Attestation[]>();
  for (const r of log.records()) {
    if (r.concept !== key(WITNESS_STAMP) || (r.body as BlockStampBody).event !== 'block') continue;
    const at = { by: r.author, at: (r.body as BlockStampBody).at };
    for (const t of new Set(targets(r, 'seals'))) {
      const held = stamps.get(t);
      if (held) held.push(at);
      else stamps.set(t, [at]);
    }
  }
  return (block) => witnessedFrom(election, stamps.get(block.id) ?? []) ?? block.stamp;
}

/** The time tally judges a block by: its witnessed token time when a quorum stamped it, else its stamp. */
export function blockTime(log: PenLog, election: ElectionBody, block: Rec): number {
  return witnessedBlockAt(log, election, block.id) ?? block.stamp;
}

/** Blocks of an election that `tsa` has not stamped yet, in log order. The sweeper's work list. */
export function unstampedBlocks(log: PenLog, electionId: string, tsa: string): string[] {
  const mine = new Set(
    log
      .records()
      .filter(
        (r) =>
          r.concept === key(WITNESS_STAMP) &&
          r.author === tsa &&
          (r.body as BlockStampBody).event === 'block',
      )
      .map((r) => (r.body as BlockStampBody).block),
  );
  return log
    .records()
    .filter(
      (r) =>
        r.concept === key(VOTE_BLOCK) &&
        (r.body as { election?: string }).election === electionId &&
        !mine.has(r.id),
    )
    .map((r) => r.id);
}

/** A TSA an officer declares for an election proposal, as the daemons' create-election writes it. */
export interface WitnessBody {
  readonly election: string;
  /** The TSA's name: the id its key gives. */
  readonly tsa: string;
  /** Hex Ed25519 public key. */
  readonly key: string;
}

export const declareWitness = (
  officer: string,
  proposal: Rec,
  body: WitnessBody,
  at: number,
): Rec<WitnessBody> =>
  record({
    concept: key(ELECTION_WITNESS),
    author: officer,
    stamp: at,
    entity: `${body.election}/witness/${body.tsa}`,
    refs: [{ role: 'of', target: proposal.id }],
    body,
  });

/** The TSAs declared for an election, by name, first declaration first. */
export const declaredWitnesses = (log: PenLog, electionId: string): WitnessBody[] => {
  const seen = new Map<string, WitnessBody>();
  for (const r of log.records())
    if (r.concept === key(ELECTION_WITNESS) && (r.body as WitnessBody).election === electionId) {
      const b = r.body as WitnessBody;
      if (!seen.has(b.tsa)) seen.set(b.tsa, b);
    }
  return [...seen.values()];
};
