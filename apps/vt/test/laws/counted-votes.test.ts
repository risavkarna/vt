/**
 * Laws E3, H6 and F1: a vote is counted at most once per registrant and ballot, only when each
 * voter of a counted block is an active registrant on the sealed roll, and only when that voter
 * consented through a device associated with them.
 */

import { generateSigningKey } from '@cosys/crypto';
import { PenLog, type Rec } from '@cosys/meta';
import { expect } from 'vitest';

import { ASSOCIATION, key, sharedRegistry } from '../../src/concepts';
import { resultsOf, type Results } from '../../src/election/results';
import { formBlocks, tally } from '../../src/election/count';
import { sealVote } from '../../src/election/keys';
import { blockRecord, consentRecord } from '../../src/election/pool';
import { stamp } from '../../src/election/witness';
import { userIdOf } from '../../src/governance/found';
import { record } from '../../src/records';
import { Directory, Signer } from '../../src/signing';
import { validate, type Doorway } from '../../src/validation';
import { formed } from '../support/formed';
import { keeps } from '../support/law';
import {
  EID,
  ELECTION,
  GROUP,
  HOLDERS,
  KEYED,
  castElection,
  deviceFor,
  e,
  stamps,
  wholeElection,
} from '../support/election';

const votersOf = (voters: readonly string[]) =>
  voters.map((voter, i) => ({
    vote: sealVote(GROUP, EID, 'chair', i % 2 === 0 ? 'asha' : 'bimal'),
    voter,
  }));

const sum = (counts: Readonly<Record<string, number>>): number =>
  Object.values(counts).reduce((a, b) => a + b, 0);

keeps(
  'E3',
  'at most one vote of a registrant on a ballot is counted, whatever blocks arrive',
  () => {
    const log = wholeElection({ v1: 'asha', v2: 'bimal', v3: 'bimal' });
    const before = tally(log, ELECTION, EID, ['v1', 'v2', 'v3']);
    expect(before?.disputed).toEqual([]);
    expect(sum(before?.counts.chair ?? {})).toBe(3);

    // A second block naming the same voters is excluded; no one is counted twice.
    const again = blockRecord(EID, 'chair', formed(votersOf(['v1', 'v2', 'v3']), 'v1', 22));
    const withAgain = log.append(again).appendAll(stamps(again.id, 22));
    const t = tally(withAgain, ELECTION, EID, ['v1', 'v2', 'v3']);
    expect(t?.disputed).toEqual(['v1', 'v2', 'v3']);
    expect(sum(t?.counts.chair ?? {})).toBe(3);
    expect(t?.excluded.some((x) => x.block === again.id && /already counted/.test(x.reason))).toBe(
      true,
    );

    // A block naming one voter twice is not counted either; the door refuses it as well.
    const twice = blockRecord(EID, 'chair', formed(votersOf(['v1', 'v1', 'v2']), 'v1', 22));
    const t2 = tally(log.append(twice).appendAll(stamps(twice.id, 22)), ELECTION, EID, ['v1', 'v2', 'v3']);
    expect(sum(t2?.counts.chair ?? {})).toBe(3);
    expect(t2?.excluded.some((x) => x.block === twice.id && /twice/.test(x.reason))).toBe(true);

    const dir = new Directory();
    const signer = new Signer('v1', 'person');
    dir.add('v1', signer.key, 'person');
    const signed = signer.sign(twice);
    expect(validate(signed, PenLog.of<unknown>([e, twice]), { concepts: sharedRegistry(), directory: dir })).toEqual({
      refused: 'no voter twice',
    });
  },
);

keeps(
  'H6',
  'no vote is counted from a consent signed by a key not associated with its registrant',
  () => {
    const entries = votersOf(['v1', 'v2', 'v3']);
    const block = blockRecord(EID, 'chair', formed(entries, 'v1', 21));

    const dir = new Directory();
    const signers = new Map<string, Signer>();
    for (const name of ['v1', 'v2', 'v3']) {
      const signer = new Signer(name, 'person');
      dir.add(name, signer.key, 'person');
      signers.set(name, signer);
    }

    // A device key's user id is what a record names as its author, and an association binds it to
    // the registrant.
    const secret = generateSigningKey();
    const probe = new Signer('probe', 'person', secret);
    const device = new Signer(userIdOf(probe.key), 'person', secret);
    dir.add(device.name, device.key, 'person');
    const association = record({
      concept: key(ASSOCIATION),
      author: 'o1',
      stamp: 1,
      entity: `assoc/${EID}/v1`,
      body: {
        registrant: 'v1',
        deviceKey: device.key,
        expiration: new Date(2030, 0, 1).toISOString(),
      },
    });
    const door: Doorway = { concepts: sharedRegistry(), directory: dir };
    const held = PenLog.of<unknown>([e, block]);

    // The voter's own signature is enough.
    const own = signers.get('v1')!.sign(consentRecord(block, 'v1', 'v1', 30));
    expect(validate(own, held, door)).toBe('valid');

    // A device with no association cannot consent for the voter: its consent waits outside every
    // view, since the association may still arrive...
    const waits = { pending: `no association of v1 with the device ${device.name} is held yet` };
    const unassociated = device.sign(consentRecord(block, 'v1', device.name, 30));
    expect(validate(unassociated, held, door)).toEqual(waits);
    // ...nor write the block as the voter's first voter.
    const theirs = blockRecord(EID, 'chair', formed(entries, device.name, 21));
    const signedBlock = device.sign(theirs);
    expect(validate(signedBlock, PenLog.of<unknown>([e, theirs]), door)).toEqual(waits);

    // With the association in the log, the same device's consent and block are valid.
    const associated = held.append(association);
    expect(validate(unassociated, associated, door)).toBe('valid');
    expect(validate(signedBlock, PenLog.of<unknown>([e, theirs, association]), door)).toBe('valid');

    // On the count path a block without each voter's consent is excluded, and with consents it counts.
    // These are upstream-shaped saved votes: the opened choice carries the answers JSON.
    const saved = (choice: string): string =>
      sealVote(
        GROUP,
        EID,
        'chair',
        JSON.stringify({ answers: [{ questionCode: 'chair', optionCodes: [choice] }] }),
      );
    const countBlock = blockRecord(
      EID,
      'chair',
      formed(
        ['v1', 'v2', 'v3'].map((voter, i) => ({ vote: saved(i === 0 ? 'asha' : 'bimal'), voter })),
        'v1',
        21,
      ),
    );
    let base = KEYED.log
      .append(stamp('t1', EID, 'polls_closed', 30))
      .append(stamp('t2', EID, 'polls_closed', 30));
    for (const h of HOLDERS.slice(0, 2)) base = base.append(h.release(base, 30));
    const noConsent = base.append(countBlock).appendAll(stamps(countBlock.id, 21));
    const before = resultsOf(noConsent, EID) as Extract<Results, { status: 'tallied' }>;
    expect(before.status).toBe('tallied');
    expect(before.totals.valid).toBe(0);
    expect(before.totals.excluded).toBe(3);
    const withConsents = noConsent.appendAll(
      ['v1', 'v2', 'v3'].map((v) => consentRecord(countBlock, v, v, 30)),
    );
    const after = resultsOf(withConsents, EID) as Extract<Results, { status: 'tallied' }>;
    expect(after.status).toBe('tallied');
    expect(after.totals.valid).toBe(3);
  },
);

keeps(
  'F1',
  'every member of a counted block is an active registrant on the sealed roll',
  () => {
    const cast = castElection({ v1: 'asha', v2: 'bimal', v3: 'bimal' });
    const roll = cast.roll;
    expect(roll).toEqual(['v1', 'v2', 'v3']);

    // A final vote from a key off the roll is refused before it can enter a block.
    const ghost = deviceFor('ghost', 'asha').finalVote('chair', GROUP);
    const pooled = formBlocks([...cast.finals, ghost!], ELECTION, EID, roll, 21);
    expect(pooled.refused.some((r) => r.voter === 'ghost' && /final roll/.test(r.reason))).toBe(
      true,
    );
    expect(pooled.blocks.every((b) => !b.body.voters.includes('ghost'))).toBe(true);

    // A block naming a voter off the roll is excluded from the tally.
    const log = wholeElection({ v1: 'asha', v2: 'bimal', v3: 'bimal' });
    const rogue = blockRecord(EID, 'chair', formed(votersOf(['ghost', 'v1', 'v2']), 'ghost', 21));
    const t = tally(log.append(rogue).appendAll(stamps(rogue.id, 21)), ELECTION, EID, roll);
    expect(sum(t?.counts.chair ?? {})).toBe(3);
    expect(t?.excluded.some((x) => x.block === rogue.id && /not on the roll/.test(x.reason))).toBe(
      true,
    );
  },
);
