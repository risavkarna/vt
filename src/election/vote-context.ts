/**
 * What a voter's peer reads of the election before a vote (upstream `workflows` `voter/election-read.ts`
 * `toVoterBallot` and `voter/vote-casting.ts` `resolveVoteSelections`, and `vote-cli`
 * `verbs/voter/cast.ts` `selectionsForChoiceIndex`, read at a8b3835): the confirmed ballots as
 * offices, a choice index as selections, and selections checked against the offices.
 *
 * vt's ballots hold only upstream's select questions, each required and with one choice, so no
 * question is unsupported or depends on another.
 *
 * @module
 */

import type { BallotProposalBody } from './ballots';

export interface Office {
  /** `<ballot>:<question code>`. */
  readonly id: string;
  readonly ballotId: string;
  readonly questionCode: string;
  readonly required: boolean;
  readonly voteFor: number;
  readonly candidates: readonly { readonly id: string; readonly optionCode: string }[];
}

export interface QuestionRef {
  readonly officeId: string;
  readonly ballotId: string;
  readonly questionCode: string;
}

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const compareRefs = (a: QuestionRef, b: QuestionRef): number => compareText(a.officeId, b.officeId);

/** Upstream's `toVoterBallot`: each ballot's questions as offices, ballots by id, questions in order. */
export function officesOf(ballots: readonly BallotProposalBody[]): Office[] {
  return [...ballots]
    .sort((a, b) => compareText(a.ballot, b.ballot))
    .flatMap((b) =>
      [...b.questions]
        .sort((x, y) => x.sequence - y.sequence)
        .map((q) => ({
          id: `${b.ballot}:${q.code}`,
          ballotId: b.ballot,
          questionCode: q.code,
          required: true,
          voteFor: 1,
          candidates: q.options.map((o) => ({
            id: `${b.ballot}:${q.code}:${o.code}`,
            optionCode: o.code,
          })),
        })),
    );
}

/** The rig's rule: choice index `n` picks candidate `n % candidates` of every office that has one. */
export function selectionsForChoiceIndex(
  offices: readonly Office[],
  n: number,
): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const o of offices) {
    const c = o.candidates[n % Math.max(1, o.candidates.length)];
    if (c) out[o.id] = [c.id];
  }
  return out;
}

export type SelectionResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly reason: 'selection-invalid' | 'required-unanswered';
      readonly questions: readonly QuestionRef[];
    };

/**
 * Upstream's `resolveVoteSelections`, reduced to its verdict: an office not on the ballot is ignored;
 * one on it with an unusable entry refuses `selection-invalid`; a required office left blank refuses
 * `required-unanswered`. (vt's questions set no minimum, so `below-minimum` never arises.)
 */
export function resolveSelections(
  offices: readonly Office[],
  selections: Readonly<Record<string, unknown>>,
): SelectionResult {
  const byId = new Map(offices.map((o) => [o.id, o]));
  const answered = new Set<string>();
  const invalid: QuestionRef[] = [];
  for (const [officeId, ids] of Object.entries(selections)) {
    const o = byId.get(officeId);
    if (o === undefined) continue;
    const ref = { officeId, ballotId: o.ballotId, questionCode: o.questionCode };
    if (!Array.isArray(ids)) {
      invalid.push(ref);
      continue;
    }
    if (ids.length === 0) continue;
    const codes = new Set<string>();
    let bad = false;
    for (const id of ids) {
      const c = o.candidates.find((x) => x.id === id);
      if (c === undefined) {
        bad = true;
        break;
      }
      codes.add(c.optionCode);
    }
    if (bad || codes.size > o.voteFor) invalid.push(ref);
    else answered.add(officeId);
  }
  if (invalid.length > 0)
    return { ok: false, reason: 'selection-invalid', questions: invalid.sort(compareRefs) };
  const missing = offices
    .filter((o) => o.required && !answered.has(o.id))
    .map((o) => ({ officeId: o.id, ballotId: o.ballotId, questionCode: o.questionCode }))
    .sort(compareRefs);
  if (missing.length > 0) return { ok: false, reason: 'required-unanswered', questions: missing };
  return { ok: true };
}
