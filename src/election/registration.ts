/**
 * Registration as records (ADR-0001, law B4). A request is never changed: an officer's decision is a
 * new record that `decides` it, and a registrant's status is a fold over the decisions, which need
 * the officer quorum. Two officers who decide differently both stand, and the status is `disputed`
 * (tda ADR-39's rule).
 *
 * The roll closes by a quorum seal (ADR-0004, law E2): each officer signs the roll as they see it,
 * and the roll is the one a quorum signed identically. A decision outside that roll never counts.
 *
 * @module
 */

import { sealCounts, targets, type PenLog, type Rec } from '@cosys/meta';

import { REGISTRATION_DECISION, REGISTRATION_REQUEST, ROLL_FINAL, key } from '../concepts';
import { canonicalJson, record } from '../records';
import { officerRule, type ElectionBody } from './election';

export type Outcome = 'a' | 'r';
export type Status = 'p' | Outcome | 'disputed';

export interface RequestBody {
  readonly election: string;
}

export interface DecisionBody {
  readonly outcome: Outcome;
}

export interface RollBody {
  readonly election: string;
  readonly voters: readonly string[];
}

/** A voter's request to be on an election's roll. One per voter per election: its entity. */
export const requestRegistration = (
  voter: string,
  electionId: string,
  at: number,
): Rec<RequestBody> =>
  record({
    concept: key(REGISTRATION_REQUEST),
    author: voter,
    stamp: at,
    entity: `${electionId}/voter/${voter}`,
    body: { election: electionId },
  });

/** An officer's decision on a request: p→a or p→r. */
export function decide(
  officer: string,
  election: ElectionBody,
  request: Rec,
  outcome: Outcome,
  at: number,
): Rec<DecisionBody> {
  if (!election.officers.includes(officer))
    throw new Error(`${officer} is not an officer of this election`);
  if (request.concept !== key(REGISTRATION_REQUEST))
    throw new Error('only a registration request can be decided');
  return record({
    concept: key(REGISTRATION_DECISION),
    author: officer,
    stamp: at,
    entity: request.entity,
    refs: [{ role: 'decides', target: request.id }],
    body: { outcome },
  });
}

const requestsOf = (log: PenLog, electionId: string): Rec<RequestBody>[] =>
  log
    .records()
    .filter(
      (r) =>
        r.concept === key(REGISTRATION_REQUEST) && (r.body as RequestBody).election === electionId,
    ) as Rec<RequestBody>[];

/**
 * A voter's status: a fold of the officers' decisions on their request, in any order. A decision
 * needs the election's officer quorum, as upstream's threshold signing does (law D2): `a` or `r`
 * once that many distinct officers decided the same way and none the other, `disputed` once
 * officers disagree, `p` until then.
 */
export function status(
  log: PenLog,
  election: ElectionBody,
  electionId: string,
  voter: string,
): Status | null {
  const req = requestsOf(log, electionId).find((r) => r.author === voter);
  if (!req) return null;
  const by = { a: new Set<string>(), r: new Set<string>() };
  for (const r of log.records()) {
    if (r.concept !== key(REGISTRATION_DECISION) || !election.officers.includes(r.author)) continue;
    if (!targets(r, 'decides').includes(req.id)) continue;
    by[(r.body as DecisionBody).outcome].add(r.author);
  }
  if (by.a.size > 0 && by.r.size > 0) return 'disputed';
  if (by.a.size >= election.officerNeed) return 'a';
  if (by.r.size >= election.officerNeed) return 'r';
  return 'p';
}

/** The voters approved so far, sorted. */
export const approved = (log: PenLog, election: ElectionBody, electionId: string): string[] =>
  requestsOf(log, electionId)
    .map((r) => r.author)
    .filter((v) => status(log, election, electionId, v) === 'a')
    .sort();

/** An officer's signature on the roll as they see it now. */
export function signRoll(
  officer: string,
  election: ElectionBody,
  electionId: string,
  log: PenLog,
  at: number,
): Rec<RollBody> {
  if (!election.officers.includes(officer))
    throw new Error(`${officer} is not an officer of this election`);
  return record({
    concept: key(ROLL_FINAL),
    author: officer,
    stamp: at,
    entity: `${electionId}/roll`,
    refs: [{ role: 'seals', target: electionId }],
    body: { election: electionId, voters: approved(log, election, electionId) },
  });
}

/**
 * The final roll: the voter list a quorum of officers signed identically, or `null` before that.
 * Each roll is sealed at the stamp of its need-th distinct officer signature; the first roll sealed
 * is final (ties to the smaller canonical text), so a later, longer roll never replaces it (law E2)
 * and every replica picks the same one.
 */
export function finalRoll(
  log: PenLog,
  election: ElectionBody,
  electionId: string,
): readonly string[] | null {
  const byRoll = new Map<string, { voters: readonly string[]; first: Map<string, number> }>();
  for (const r of log.records()) {
    if (r.concept !== key(ROLL_FINAL) || (r.body as RollBody).election !== electionId) continue;
    if (!election.officers.includes(r.author)) continue;
    const voters = [...(r.body as RollBody).voters].sort();
    const k = canonicalJson(voters);
    const entry = byRoll.get(k) ?? { voters, first: new Map<string, number>() };
    const had = entry.first.get(r.author);
    if (had === undefined || r.stamp < had) entry.first.set(r.author, r.stamp);
    byRoll.set(k, entry);
  }
  let best: { at: number; k: string; voters: readonly string[] } | null = null;
  for (const [k, e] of byRoll) {
    if (
      !sealCounts(
        officerRule(election),
        [...e.first.keys()].map((by) => ({ by })),
      ).counts
    )
      continue;
    const at = [...e.first.values()].sort((x, y) => x - y)[election.officerNeed - 1] as number;
    if (!best || at < best.at || (at === best.at && k < best.k)) best = { at, k, voters: e.voters };
  }
  return best ? best.voters : null;
}
