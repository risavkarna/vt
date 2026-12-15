/**
 * Certification (plan 6.2; law E5): a certification takes effect once the officer quorum has signed
 * one proposal naming the sealed tally, one per election, read the same from the same records in any
 * order; a proposal naming another root, or signed by someone who is not an officer, never counts.
 */

import { PenLog, gen, type Gen, type Rec } from '@cosys/meta';
import { describe, expect, it } from 'vitest';

import { createElection, type ElectionBody } from '../../src/election/election';
import {
  STATEMENT_MAX,
  certification,
  cosignCertification,
  proposeCertification,
  type ProposalBody,
} from '../../src/election/certify';
import { record } from '../../src/records';
import { forAll, keeps } from '../support/law';

const E: ElectionBody = {
  title: 'Board 2027',
  officers: ['o1', 'o2', 'o3'],
  officerNeed: 2,
  tsas: ['t1', 't2', 't3'],
  tsaNeed: 2,
  keyholders: ['k1', 'k2', 'k3'],
  keyholderNeed: 2,
  ballots: [{ id: 'chair', options: ['asha', 'bimal'] }],
  registrationEnds: 10,
  draftsClose: 20,
  castingOpens: 21,
  castingCloses: 30,
};
const el = createElection('o1', 1, E);
const ROOT = 'aa'.repeat(32);
const OTHER = 'bb'.repeat(32);

/** Proposals by officers (and one outsider) on the sealed root or another, then co-signs. */
const certLog: Gen<PenLog> = (r) => {
  const recs: Rec[] = [el];
  const proposals: Rec<ProposalBody>[] = [];
  const n = gen.int(0, 3)(r);
  for (let i = 0; i < n; i++) {
    const by = gen.pick(['o1', 'o2', 'o3'] as const)(r);
    const p = proposeCertification(
      by,
      E,
      el.id,
      gen.int(0, 3)(r) > 0 ? ROOT : OTHER,
      gen.pick(['positive', 'negative'] as const)(r),
      gen.pick(['', 'as counted'] as const)(r),
      40 + gen.int(0, 5)(r),
    );
    proposals.push(p);
    recs.push(p);
  }
  const m = gen.int(0, 6)(r);
  for (let i = 0; i < m && proposals.length > 0; i++) {
    const p = proposals[gen.int(0, proposals.length - 1)(r)] as Rec<ProposalBody>;
    const by = gen.pick(['o1', 'o2', 'o3', 'x9'] as const)(r);
    recs.push(
      by === 'x9'
        ? record({
            concept: 'certification@1',
            author: by,
            stamp: 50,
            entity: `${p.entity}/cosign/x9`,
            refs: [{ role: 'enacts', target: p.id }],
            body: { election: el.id },
          })
        : cosignCertification(by, E, p, 45 + gen.int(0, 5)(r)),
    );
  }
  return PenLog.of<unknown>(recs);
};

/** The reference: officers who signed each proposal on the sealed root, the proposer included. */
function quorate(log: PenLog): Set<string> {
  const out = new Set<string>();
  for (const p of log.records().filter((x) => x.concept === 'certification_proposal@1')) {
    if ((p.body as ProposalBody).root !== ROOT) continue;
    const by = new Set([p.author]);
    for (const c of log.records())
      if (
        c.concept === 'certification@1' &&
        E.officers.includes(c.author) &&
        c.refs.some((x) => x.role === 'enacts' && x.target === p.id)
      )
        by.add(c.author);
    if (by.size >= E.officerNeed) out.add(p.id);
  }
  return out;
}

describe('certification', () => {
  keeps(
    'E5',
    'certified exactly when a proposal on the sealed tally has an officer quorum, one per election, in any order',
    () => {
      forAll(
        'certification',
        certLog,
        (log) => {
          const c = certification(log, E, el.id, ROOT);
          const q = quorate(log);
          if (q.size === 0) return c.status !== 'certified';
          if (c.status !== 'certified' || !q.has(c.proposal) || c.root !== ROOT) return false;
          const shuffled = PenLog.of<unknown>([...log.records()].reverse());
          return JSON.stringify(certification(shuffled, E, el.id, ROOT)) === JSON.stringify(c);
        },
        { seed: 65, runs: 300 },
      );
    },
  );

  it('nothing is certified before the result is sealed', () => {
    const p = proposeCertification('o1', E, el.id, ROOT, 'positive', '', 40);
    const log = PenLog.of<unknown>([el, p, cosignCertification('o2', E, p, 41)]);
    expect(certification(log, E, el.id, null)).toEqual({ status: 'none' });
    expect(certification(log, E, el.id, ROOT)).toMatchObject({
      status: 'certified',
      outcome: 'positive',
      signed: ['o1', 'o2'],
      at: 41,
    });
  });

  it('refuses a proposal by a non-officer, a bad outcome or an overlong statement', () => {
    expect(() => proposeCertification('x9', E, el.id, ROOT, 'positive', '', 40)).toThrow(
      'not an officer',
    );
    expect(() => proposeCertification('o1', E, el.id, ROOT, 'maybe' as 'positive', '', 40)).toThrow(
      'outcome',
    );
    expect(() =>
      proposeCertification('o1', E, el.id, ROOT, 'positive', 'x'.repeat(STATEMENT_MAX + 1), 40),
    ).toThrow('at most');
  });
});
