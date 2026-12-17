/**
 * Law C2: for every L ⊆ L′ and monotone kind, view(L) ≤ view(L′).
 *
 * The log is a whole election with its result sealed by two officers, and L ranges over seeded
 * sub-logs of it. Each view of a monotone kind is read on both, and must only grow: the sets
 * (stamps, releasers, consents, result signers, roll signers, cosigners) by inclusion, the seals
 * (roll final, polls closed, drafts closed, result sealed) by "sealed stays sealed". A view of a
 * non-monotone kind, the live draft or a tally, is not on this list: those wait on a seal (E1).
 */

import { PenLog, type Rec } from '@cosys/meta';

import { ROLL_FINAL, SIGNING_SESSION, VOTE_BLOCK, VOTE_BLOCK_VOTER, key } from '../../src/concepts';
import { result, signResult, tally, type BlockBody } from '../../src/election/count';
import { consentRecord } from '../../src/election/pool';
import { finalRoll } from '../../src/election/registration';
import { goodReleasers, sealsOf } from '../../src/election/results';
import { attestations, stamp, witnessedAt } from '../../src/election/witness';
import { cosignRecord, signersOf } from '../../src/governance/admin';
import { record } from '../../src/records';
import { forAll, keeps } from '../support/law';
import { EID, ELECTION, wholeElection } from '../support/election';

const session = record({
  concept: key(SIGNING_SESSION),
  author: 'o1',
  stamp: 1,
  entity: 'authority/a/signing/rad',
  refs: [],
  body: { scope: 'rad' },
});

/** The whole log: an election counted and sealed, and a session three officers cosigned. */
function whole(): PenLog {
  let log = wholeElection({ va: 'asha', vb: 'bimal', vc: 'asha', vd: 'bimal' });
  const roll = finalRoll(log, ELECTION, EID) as readonly string[];
  const t = tally(log, ELECTION, EID, roll);
  if (!t) throw new Error('the fixture election did not count');
  for (const o of ['o1', 'o2']) log = log.append(signResult(o, ELECTION, EID, t, 31));
  for (const tsa of ['t1', 't2']) log = log.append(stamp(tsa, EID, 'drafts_close', 20));
  for (const b of log.records().filter((r) => r.concept === key(VOTE_BLOCK)) as Rec<BlockBody>[])
    for (const v of b.body.voters) log = log.append(consentRecord(b, v, v, 22));
  log = log.append(session);
  for (const o of ['o2', 'o3', 'o4']) log = log.append(cosignRecord(session, o, 2));
  return log;
}
const L = whole();

const set = (xs: Iterable<string>): string[] => [...new Set(xs)].sort();
const ids = (rs: readonly Rec[]): string[] => set(rs.map((r) => r.id));

/** The monotone views, each as a set of strings, so ≤ is inclusion. A seal reads as {sealed}. */
const VIEWS: Readonly<Record<string, (log: PenLog) => string[]>> = {
  'polls-closed stamps': (log) => set(attestations(log, EID, 'polls_closed').map((a) => a.by)),
  'drafts-close stamps': (log) => set(attestations(log, EID, 'drafts_close').map((a) => a.by)),
  'good releasers': (log) => set(goodReleasers(log, EID)),
  'block consents': (log) => ids(log.records().filter((r) => r.concept === key(VOTE_BLOCK_VOTER))),
  'result signatures': (log) => ids(sealsOf(log, EID)),
  'roll signatures': (log) => ids(log.records().filter((r) => r.concept === key(ROLL_FINAL))),
  cosigners: (log) => set(signersOf(log.records(), session)),
  'roll final': (log) => (finalRoll(log, ELECTION, EID) === null ? [] : ['sealed']),
  'polls closed': (log) =>
    witnessedAt(log, ELECTION, EID, 'polls_closed') === null ? [] : ['sealed'],
  'drafts closed': (log) =>
    witnessedAt(log, ELECTION, EID, 'drafts_close') === null ? [] : ['sealed'],
  'result sealed': (log) => {
    const roll = finalRoll(L, ELECTION, EID) as readonly string[];
    return result(log, ELECTION, EID, roll).status === 'sealed' ? ['sealed'] : [];
  },
};

keeps('C2', 'every view of a monotone kind only grows from a sub-log to the whole log', () => {
  // The fixture reaches every view, so no inclusion below holds by being empty.
  for (const [name, view] of Object.entries(VIEWS))
    if (view(L).length === 0) throw new Error(`${name} is empty on the whole log`);
  const all = L.records();
  forAll(
    'C2 monotone views',
    (r) => {
      const keep = r();
      const small = all.filter(() => r() < keep);
      // L ⊆ L′ ⊆ the whole log: a sub-log and a larger sub-log that contains it.
      const more = all.filter((x) => small.includes(x) || r() < 0.5);
      return { small: PenLog.of(small), more: PenLog.of(more) };
    },
    ({ small, more }) =>
      Object.values(VIEWS).every((view) => {
        const big = new Set(view(more));
        return view(small).every((x) => big.has(x)) && view(more).every((x) => view(L).includes(x));
      }),
    { seed: 20261217, runs: 120 },
  );
});
