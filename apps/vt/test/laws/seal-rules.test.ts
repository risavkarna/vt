/**
 * Law E1: every step that depends on an absence names a seal rule (quorum, witness or lease).
 *
 * vt decides from an absence in seven steps: the final roll, the draft close, the polls close, a
 * block's witnessed time, the result seal, certification, and an administration change. Each waits
 * for a seal whose rule the election or the administration declares. Three checks keep that true:
 *
 * - **The fence.** Every `sealCounts` call in `src/` takes the election's declared rule
 *   (`officerRule` or `tsaRule`), and the one quorum counted outside it, the administration's, goes
 *   through `sealed`. A new step that counts a seal another way fails here until it names its rule.
 * - **The behaviour.** Each step stays unsettled one signature or stamp short of its rule's need,
 *   and settles at the need: it waits for the seal, not for a silence.
 * - **The concepts.** Every concept with the `seals` role is read by one of these steps.
 *
 * Guards on a party's own clock (the voter's "voting closed", the pool former's casting period,
 * the TSA daemon waiting for the deadline) only stop that party from writing. Nobody else reads
 * them: the tally judges every block again by witnessed time.
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { PenLog, type Rec } from '@cosys/meta';
import { expect } from 'vitest';

import { RESULT_SEAL, ROLL_FINAL, WITNESS_STAMP, key } from '../../src/concepts';
import {
  cosignCertification,
  certification,
  proposeCertification,
} from '../../src/election/certify';
import { result, signResult, tally, tallyRoot } from '../../src/election/count';
import { finalRoll, signRoll } from '../../src/election/registration';
import { VoterDevice } from '../../src/election/vote';
import { stamp, stampBlock, witnessedAt, witnessedBlockAt } from '../../src/election/witness';
import { sealed } from '../../src/governance/admin';
import { keeps } from '../support/law';
import { EID, ELECTION, KEYED, castElection, registered, wholeElection } from '../support/election';

const SRC = new URL('../../src/', import.meta.url).pathname;

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? sources(p) : p.endsWith('.ts') ? [p] : [];
  });
}

keeps('E1', 'every seal vt counts in src/ names the rule its election declares', () => {
  const calls: string[] = [];
  for (const file of sources(SRC)) {
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(/\bsealCounts\(\s*([^,]*),/g)) {
      calls.push(file);
      expect(m[1], `${file}: sealCounts without a declared rule`).toMatch(
        /^(officerRule|tsaRule)\(/,
      );
    }
  }
  // The steps the behaviour test below drives: roll, draft close, polls close, block time,
  // result, certification. A new call site is a new step and belongs in that test too.
  expect(calls.length).toBe(6);
});

/** The final roll's records: a registered log with its roll signatures taken out. */
const unsigned = (voters: readonly string[]): PenLog =>
  PenLog.of(
    registered(voters)
      .records()
      .filter((r) => r.concept !== key(ROLL_FINAL)),
  );

keeps(
  'E1',
  'each absence-dependent step waits one short of its rule’s need and settles at it',
  () => {
    // Final roll: a quorum of two officers.
    const reg = unsigned(['va', 'vb', 'vc']);
    const roll = (by: readonly string[]): readonly string[] | null =>
      finalRoll(reg.appendAll(by.map((o) => signRoll(o, ELECTION, EID, reg, 10))), ELECTION, EID);
    expect(roll(['o1'])).toBeNull();
    expect(roll(['o1', 'o2'])).toEqual(['va', 'vb', 'vc']);

    // Polls close: a witness seal of two declared TSAs.
    const one = KEYED.log.append(stamp('t1', EID, 'polls_closed', 30));
    expect(witnessedAt(one, ELECTION, EID, 'polls_closed')).toBeNull();
    expect(
      witnessedAt(one.append(stamp('t2', EID, 'polls_closed', 31)), ELECTION, EID, 'polls_closed'),
    ).toBe(31);
    // An undeclared TSA does not count toward it.
    expect(
      witnessedAt(one.append(stamp('tx', EID, 'polls_closed', 30)), ELECTION, EID, 'polls_closed'),
    ).toBeNull();

    // Draft close, on the voter's device: the same witness rule.
    const d = new VoterDevice('va', ELECTION, EID);
    d.draft('chair', 'asha', 11);
    expect(d.observe(PenLog.of<unknown>([stamp('t1', EID, 'drafts_close', 20)]))).toBe(false);
    expect(
      d.observe(
        PenLog.of<unknown>([
          stamp('t1', EID, 'drafts_close', 20),
          stamp('t2', EID, 'drafts_close', 20),
        ]),
      ),
    ).toBe(true);

    // A block's witnessed time.
    const { log: cast, blocks } = castElection(
      { va: 'asha', vb: 'bimal', vc: 'asha' },
      21,
      false,
    );
    const b = (blocks[0] as Rec).id;
    const tokened = cast.append(stampBlock('t1', b, 22));
    expect(witnessedBlockAt(tokened, ELECTION, b)).toBeNull();
    expect(witnessedBlockAt(tokened.append(stampBlock('t3', b, 23)), ELECTION, b)).toBe(23);

    // Result: a quorum of officers on one tally root.
    const whole = wholeElection({ va: 'asha', vb: 'bimal', vc: 'asha' });
    const r = finalRoll(whole, ELECTION, EID) as readonly string[];
    const t = tally(whole, ELECTION, EID, r);
    if (!t) throw new Error('the fixture did not count');
    const once = whole.append(signResult('o1', ELECTION, EID, t, 31));
    expect(result(once, ELECTION, EID, r).status).toBe('pending');
    const twice = once.append(signResult('o2', ELECTION, EID, t, 31));
    expect(result(twice, ELECTION, EID, r).status).toBe('sealed');

    // Certification: a quorum of officers on one proposal.
    const p = proposeCertification('o1', ELECTION, EID, tallyRoot(t), 'positive', 'certified', 32);
    expect(certification(twice.append(p), ELECTION, EID, tallyRoot(t)).status).toBe('waiting');
    expect(
      certification(
        twice.append(p).append(cosignCertification('o2', ELECTION, p, 33)),
        ELECTION,
        EID,
        tallyRoot(t),
      ).status,
    ).toBe('certified');

    // An administration change: a quorum of the scope's holders.
    expect(sealed(['o1', 'o2', 'o3'], 2, ['o1'])).toBe(false);
    expect(sealed(['o1', 'o2', 'o3'], 2, ['o1', 'o2'])).toBe(true);
    expect(sealed(['o1', 'o2', 'o3'], 2, ['o1', 'outsider'])).toBe(false);
  },
);

keeps('E1', 'every concept with the seals role is read by a step that waits for its rule', () => {
  const READ_BY: Readonly<Record<string, string>> = {
    [ROLL_FINAL.name]: 'finalRoll, quorum',
    [WITNESS_STAMP.name]: 'witnessedAt and witnessedBlockAt, witness',
    [RESULT_SEAL.name]: 'result, quorum',
  };
  const concepts = readFileSync(join(SRC, 'concepts.ts'), 'utf8');
  const sealing = [...concepts.matchAll(/elect\('(\w+)',\s*'\w+',\s*\[[^\]]*'seals'/g)].map(
    (m) => m[1],
  );
  expect(sealing.sort()).toEqual(Object.keys(READ_BY).sort());
});
