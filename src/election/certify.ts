/**
 * Certification (plan task 6.2; upstream `doc/election.md` §Certification and schema version 3's
 * `ElectionCertificationProposal` and `ElectionCertification`; law E5).
 *
 * Once the result is sealed, an officer proposes that the authority certify it, positively or
 * negatively, with a statement of at most 2,000 characters. The proposal names the sealed tally's
 * root. Other officers co-sign it (`CERTIFICATION`, which `enacts` the proposal); the proposer's own
 * signature counts. It takes effect once the election's officer quorum has signed, as upstream's
 * certification does at the authority's 'mel' threshold. One certification per election: if more
 * than one proposal reaches quorum, the one whose quorum was reached first stands (then the lower
 * id), so every party reads the same certification from the same records. Nothing is changed or
 * removed: a later proposal is a record beside the first, and never replaces it.
 *
 * A proposal for a root that is not the sealed result's is never counted. Proposals and co-signs
 * are reserved: an agent key never signs one (`signing.ts`).
 *
 * @module
 */

import { sealCounts, targets, type PenLog, type Rec } from '@cosys/meta';

import { CERTIFICATION, CERTIFICATION_PROPOSAL, key } from '../concepts';
import { record } from '../records';
import { officerRule, type ElectionBody } from './election';

export type Outcome = 'positive' | 'negative';
export const STATEMENT_MAX = 2000;

export interface ProposalBody {
  readonly election: string;
  readonly root: string;
  readonly outcome: Outcome;
  readonly statement: string;
}

export interface CosignBody {
  readonly election: string;
}

/** An officer's proposal that the authority certify the sealed tally whose root is `root`. */
export function proposeCertification(
  officer: string,
  election: ElectionBody,
  electionId: string,
  root: string,
  outcome: Outcome,
  statement: string,
  at: number,
): Rec<ProposalBody> {
  if (!election.officers.includes(officer))
    throw new Error(`${officer} is not an officer of this election`);
  if (outcome !== 'positive' && outcome !== 'negative')
    throw new Error('outcome is positive or negative');
  if (statement.length > STATEMENT_MAX)
    throw new Error(`a statement is at most ${STATEMENT_MAX} characters`);
  return record({
    concept: key(CERTIFICATION_PROPOSAL),
    author: officer,
    stamp: at,
    entity: `${electionId}/certification/${officer}/${at}`,
    refs: [{ role: 'of', target: electionId }],
    body: { election: electionId, root, outcome, statement },
  });
}

/** An officer's co-signature on a certification proposal. */
export function cosignCertification(
  officer: string,
  election: ElectionBody,
  proposal: Rec<ProposalBody>,
  at: number,
): Rec<CosignBody> {
  if (!election.officers.includes(officer))
    throw new Error(`${officer} is not an officer of this election`);
  return record({
    concept: key(CERTIFICATION),
    author: officer,
    stamp: at,
    entity: `${proposal.entity}/cosign/${officer}`,
    refs: [
      { role: 'of', target: proposal.body.election },
      { role: 'enacts', target: proposal.id },
    ],
    body: { election: proposal.body.election },
  });
}

export type Certification =
  | { readonly status: 'none' }
  | {
      readonly status: 'waiting';
      readonly proposals: readonly {
        readonly id: string;
        readonly outcome: Outcome;
        readonly signed: readonly string[];
      }[];
    }
  | {
      readonly status: 'certified';
      readonly proposal: string;
      readonly root: string;
      readonly outcome: Outcome;
      readonly statement: string;
      readonly signed: readonly string[];
      /** The stamp of the signature that reached quorum. */
      readonly at: number;
    };

/**
 * The election's certification, read from the log: none, waiting for co-signers, or certified.
 * `sealedRoot` is the sealed result's root (`result` in `count.ts`), or null while it is not sealed.
 */
export function certification(
  log: PenLog,
  election: ElectionBody,
  electionId: string,
  sealedRoot: string | null,
): Certification {
  if (sealedRoot === null) return { status: 'none' };
  const proposals = log
    .records()
    .filter(
      (r): r is Rec<ProposalBody> =>
        r.concept === key(CERTIFICATION_PROPOSAL) &&
        election.officers.includes(r.author) &&
        (r.body as ProposalBody).election === electionId &&
        (r.body as ProposalBody).root === sealedRoot &&
        ['positive', 'negative'].includes((r.body as ProposalBody).outcome) &&
        typeof (r.body as ProposalBody).statement === 'string' &&
        (r.body as ProposalBody).statement.length <= STATEMENT_MAX,
    );
  if (proposals.length === 0) return { status: 'none' };
  const cosigns = log
    .records()
    .filter((r) => r.concept === key(CERTIFICATION) && election.officers.includes(r.author));
  const read = proposals.map((p) => {
    const first = new Map<string, number>([[p.author, p.stamp]]);
    for (const c of cosigns)
      if (targets(c, 'enacts').includes(p.id)) {
        const had = first.get(c.author);
        if (had === undefined || c.stamp < had) first.set(c.author, c.stamp);
      }
    const signed = [...first.keys()].sort();
    const counts = sealCounts(
      officerRule(election),
      signed.map((by) => ({ by })),
    ).counts;
    const at = counts
      ? ([...first.values()].sort((x, y) => x - y)[election.officerNeed - 1] as number)
      : null;
    return { p, signed, at };
  });
  const done = read
    .filter((x): x is typeof x & { at: number } => x.at !== null)
    .sort((a, b) => a.at - b.at || (a.p.id < b.p.id ? -1 : 1));
  const won = done[0];
  if (won)
    return {
      status: 'certified',
      proposal: won.p.id,
      root: won.p.body.root,
      outcome: won.p.body.outcome,
      statement: won.p.body.statement,
      signed: won.signed,
      at: won.at,
    };
  return {
    status: 'waiting',
    proposals: read
      .map((x) => ({ id: x.p.id, outcome: x.p.body.outcome, signed: x.signed }))
      .sort((a, b) => (a.id < b.id ? -1 : 1)),
  };
}
