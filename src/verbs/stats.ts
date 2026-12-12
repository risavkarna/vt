/**
 * The officer's two count reads (`vote-cli` `verbs/officer/dashboard-verbs.ts`, read at a8b3835):
 * `network-stats` and `transparency-stats`.
 *
 * `network-stats` is upstream's floor: with no live peer count passed in (vote-cli passes none),
 * both figures are the number of relays the network names. `transparency-stats` counts the
 * authority's registration requests by status and gives the median time from receipt to decision;
 * no request here is closed as a duplicate, so `closedAsDuplicate` never appears.
 *
 * @module
 */

import { performance } from 'node:perf_hooks';

import { targets, type PenLog, type Rec } from '@cosys/meta';

import { REGISTRATION_DECISION, key } from '../concepts';
import type { Answer } from '../ctl/protocol';
import type { Peer, Registry } from '../daemon/peer';
import { networkView } from '../views/governance';
import { held, openOfficerNetwork } from './officer';
import { requestsOf, statusOf } from './intake-ceremony';

const ms = (began: number): number => Math.round(performance.now() - began);

async function networkStats(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const { log } = await openOfficerNetwork(peer, args);
  const serverCount = networkView.of(log.records())?.relays ?? 0;
  return { estimatedNodes: serverCount, serverCount, ms: ms(began) };
}

/** When a request was first decided, or null while it is pending. */
function decidedAt(all: PenLog, req: Rec): number | null {
  const stamps = all
    .records()
    .filter(
      (r) => r.concept === key(REGISTRATION_DECISION) && targets(r, 'decides').includes(req.id),
    )
    .map((r) => r.stamp);
  return stamps.length === 0 ? null : Math.min(...stamps);
}

/** Upstream's median: the middle delta, or the rounded mean of the two middle ones. */
function median(deltas: number[]): number | undefined {
  if (deltas.length === 0) return undefined;
  const sorted = [...deltas].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : Math.round(((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2);
}

async function transparencyStats(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const { net } = await openOfficerNetwork(peer, args);
  const authority = String((net.body as { authority?: unknown }).authority);
  const all = await held(peer);
  const counts = { pending: 0, approved: 0, rejected: 0 };
  const deltas: number[] = [];
  for (const r of requestsOf(all, authority)) {
    const s = statusOf(all, r);
    if (s === 'p') counts.pending++;
    else if (s === 'a') counts.approved++;
    else counts.rejected++;
    const at = decidedAt(all, r);
    if (at !== null && at - r.stamp >= 0) deltas.push(at - r.stamp);
  }
  const medianTimeToDecisionMs = median(deltas);
  return {
    ...counts,
    ...(medianTimeToDecisionMs === undefined ? {} : { medianTimeToDecisionMs }),
    ms: ms(began),
  };
}

export const STATS_VERBS: Registry = {
  'network-stats': networkStats,
  'transparency-stats': transparencyStats,
};
