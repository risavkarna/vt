/**
 * The election record and its timeline (upstream `doc/election.md`, with ADR-0003 and ADR-0005).
 *
 * The record is immutable. It names the officers and how many must sign a seal, the TSAs and how
 * many must stamp a witnessed time, the keyholders and how many released shares rebuild the
 * election key, the ballots, and four times in order:
 *
 *   registrationEnds ≤ draftsClose ≤ castingOpens < castingCloses
 *
 * Drafts close at one election-wide witnessed time just before the common casting period opens
 * (ADR-0005, vt's assumption).
 *
 * @module
 */

import { ruleRefusal, type PenLog, type Rec, type SealRule, type WindowRule } from '@cosys/meta';

import { ELECTION, key } from '../concepts';
import { record } from '../records';

export interface Ballot {
  readonly id: string;
  readonly options: readonly string[];
}

export interface ElectionBody {
  readonly title: string;
  readonly officers: readonly string[];
  readonly officerNeed: number;
  readonly tsas: readonly string[];
  readonly tsaNeed: number;
  /** Who holds shares of the election key (plan track 4). */
  readonly keyholders: readonly string[];
  /** How many released shares rebuild the key: 2 ≤ k ≤ keyholders (F8). */
  readonly keyholderNeed: number;
  /** How long a DKG round may wait before its silent keyholders are flagged; default 24 h. */
  readonly dkgRoundMs?: number;
  readonly ballots: readonly Ballot[];
  readonly registrationEnds: number;
  readonly draftsClose: number;
  readonly castingOpens: number;
  readonly castingCloses: number;
}

/** Why an election body is malformed, or `null`. */
export function electionRefusal(e: ElectionBody): string | null {
  if (e.title.trim() === '') return 'an election needs a title';
  const q = ruleRefusal(officerRule(e));
  if (q) return `officers: ${q}`;
  const w = ruleRefusal(tsaRule(e));
  if (w) return `TSAs: ${w}`;
  if (new Set(e.keyholders).size !== e.keyholders.length) return 'a keyholder is named twice';
  if (
    !Number.isInteger(e.keyholderNeed) ||
    e.keyholderNeed < 2 ||
    e.keyholderNeed > e.keyholders.length
  )
    return 'keyholders: k must be at least 2 and at most the number of keyholders';
  if (e.ballots.length === 0) return 'an election needs a ballot';
  if (new Set(e.ballots.map((b) => b.id)).size !== e.ballots.length)
    return 'two ballots share an id';
  for (const b of e.ballots) {
    if (b.options.length < 2) return `ballot ${b.id} needs two options`;
    if (new Set(b.options).size !== b.options.length) return `ballot ${b.id} repeats an option`;
  }
  const t = [e.registrationEnds, e.draftsClose, e.castingOpens, e.castingCloses];
  if (!t.every(Number.isInteger)) return 'times are whole numbers';
  if (!(
    e.registrationEnds <= e.draftsClose &&
    e.draftsClose <= e.castingOpens &&
    e.castingOpens < e.castingCloses
  ))
    return 'times run registrationEnds ≤ draftsClose ≤ castingOpens < castingCloses';
  return null;
}

/** The quorum every officer seal of this election needs (roll final, result). */
export const officerRule = (e: ElectionBody): SealRule => ({
  kind: 'quorum',
  parties: e.officers,
  need: e.officerNeed,
});

/** The witness rule every deadline of this election needs (ADR-0003). */
export const tsaRule = (e: ElectionBody): SealRule => ({
  kind: 'witness',
  witnesses: e.tsas,
  need: e.tsaNeed,
});

/** The edit window of the vote drafts: closed by the election's TSAs. */
export const draftWindow = (e: ElectionBody): WindowRule => ({
  witnessesNeeded: e.tsaNeed,
  witnesses: e.tsas,
});

/** Founds an election: the record an officer writes. Throws on a malformed body. */
export function createElection(
  officer: string,
  stamp: number,
  body: ElectionBody,
): Rec<ElectionBody> {
  const bad = electionRefusal(body);
  if (bad) throw new Error(bad);
  if (!body.officers.includes(officer))
    throw new Error(`${officer} is not one of the election's officers`);
  return record({
    concept: key(ELECTION),
    author: officer,
    stamp,
    entity: `election/${body.title}`,
    body,
  });
}

/** The election a log holds under an id. */
export function electionIn(log: PenLog, electionId: string): ElectionBody | null {
  const r = log.get(electionId);
  return r && r.concept === key(ELECTION) ? (r.body as ElectionBody) : null;
}
