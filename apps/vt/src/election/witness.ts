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
    .ofConcept(key(WITNESS_STAMP))
    .filter(
      (r) => targets(r, 'seals').includes(electionId) && (r.body as StampBody).event === event,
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
 * (its witness poll, `daemon/witness.ts`). A block too few declared TSAs have stamped has no time,
 * and does not count (ADR-0005, amendment of 2026-12-28): its own stamp is its writer's claim.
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
    .ofConcept(key(WITNESS_STAMP))
    .filter(
      (r) => targets(r, 'seals').includes(blockId) && (r.body as BlockStampBody).event === 'block',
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

/** A witnessed time from its tokens: need-th earliest of distinct declared TSAs, or null. */
export function witnessedFrom(
  election: ElectionBody,
  tokens: readonly Attestation[],
): number | null {
  const out = sealCounts(tsaRule(election), tokens);
  return out.counts && out.at !== undefined ? out.at : null;
}

/**
 * Every block's witnessed time at once, or null for one too few TSAs have stamped: the block stamps
 * are read in one pass over the log, so a count over many blocks costs one pass, not one per block.
 */
export function witnessedBlocks(
  log: PenLog,
  election: ElectionBody,
): (block: string) => number | null {
  const stamps = new Map<string, Attestation[]>();
  for (const r of log.ofConcept(key(WITNESS_STAMP))) {
    if ((r.body as BlockStampBody).event !== 'block') continue;
    const at = { by: r.author, at: (r.body as BlockStampBody).at };
    for (const t of new Set(targets(r, 'seals'))) {
      const held = stamps.get(t);
      if (held) held.push(at);
      else stamps.set(t, [at]);
    }
  }
  return (block) => witnessedFrom(election, stamps.get(block) ?? []);
}

/** Blocks of an election that `tsa` has not stamped yet, in log order. The sweeper's work list. */
export function unstampedBlocks(log: PenLog, electionId: string, tsa: string): string[] {
  const mine = new Set(
    log
      .ofConcept(key(WITNESS_STAMP))
      .filter((r) => r.author === tsa && (r.body as BlockStampBody).event === 'block')
      .map((r) => (r.body as BlockStampBody).block),
  );
  return log
    .ofConcept(key(VOTE_BLOCK))
    .filter((r) => (r.body as { election?: string }).election === electionId && !mine.has(r.id))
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
  // By concept: every ticket and vote a door checks reads this, and a pass over the whole log for
  // each cost more the more voters had registered and voted (2026-12-28).
  for (const r of log.ofConcept(key(ELECTION_WITNESS))) {
    const b = r.body as WitnessBody;
    if (b.election === electionId && !seen.has(b.tsa)) seen.set(b.tsa, b);
  }
  return [...seen.values()];
};
