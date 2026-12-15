/**
 * Witnessed times (ADR-0003): a TSA stamps an event of an election, and the event's time is the
 * need-th earliest stamp of distinct declared TSAs. The writer's clock never decides a deadline.
 *
 * @module
 */

import { sealCounts, targets, type Attestation, type PenLog, type Rec } from '@cosys/meta';

import { ELECTION_WITNESS, WITNESS_STAMP, key } from '../concepts';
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
