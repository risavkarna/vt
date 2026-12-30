/**
 * The witnessed close (laws E4 and T8): a vote cast after the polls-closed witness is not counted,
 * and a registrant with two different final votes casts none.
 */

import { expect } from 'vitest';

import { formBlocks, tally } from '../../src/election/count';
import { sealVote } from '../../src/election/keys';
import { blockRecord } from '../../src/election/pool';
import { stamp, stampBlock, unstampedBlocks } from '../../src/election/witness';
import { formed } from '../support/formed';
import { keeps } from '../support/law';
import {
  EID,
  ELECTION,
  GROUP,
  HOLDERS,
  castElection,
  deviceFor,
  registered,
  stamps,
} from '../support/election';

const sum = (counts: Readonly<Record<string, number>>): number =>
  Object.values(counts).reduce((a, b) => a + b, 0);

const block = (voters: readonly string[], at: number) =>
  blockRecord(
    EID,
    'chair',
    formed(
      voters.map((voter, i) => ({
        vote: sealVote(GROUP, EID, 'chair', i % 2 === 0 ? 'asha' : 'bimal'),
        voter,
      })),
      voters[0] as string,
      at,
    ),
  );

keeps(
  'E4',
  'a block stamped after the witnessed polls-closed time is not counted, even before castingCloses',
  () => {
    const cast = castElection({ v1: 'asha', v2: 'bimal', v3: 'bimal' });
    let log = cast.log
      .append(stamp('t1', EID, 'polls_closed', 28))
      .append(stamp('t2', EID, 'polls_closed', 28));
    for (const h of HOLDERS.slice(0, 2)) log = log.append(h.release(log, 28));
    const before = tally(log, ELECTION, EID, ['v1', 'v2', 'v3']);
    expect(sum(before?.counts.chair ?? {})).toBe(3);

    // 29 is before the election's castingCloses (30), but after the witnessed close (28).
    const late = block(['v1', 'v2', 'v3'], 29);
    const t = tally(log.append(late).appendAll(stamps(late.id, 29)), ELECTION, EID, ['v1', 'v2', 'v3']);
    expect(sum(t?.counts.chair ?? {})).toBe(3);
    expect(t?.excluded.some((x) => x.block === late.id && /outside the casting period/.test(x.reason))).toBe(
      true,
    );
  },
);

keeps(
  'T8',
  'two different final votes from one registrant on one ballot are both refused, not counted twice',
  () => {
    const log = registered(['v1', 'v2', 'v3', 'v4']);
    const roll = ['v1', 'v2', 'v3', 'v4'];
    const one = deviceFor('v1', 'asha').finalVote('chair', GROUP);
    const two = deviceFor('v1', 'bimal').finalVote('chair', GROUP);
    const others = ['v2', 'v3', 'v4'].map((v) => deviceFor(v, 'bimal').finalVote('chair', GROUP));
    const pooled = formBlocks([one!, two!, ...(others as NonNullable<(typeof others)[number]>[])], ELECTION, EID, roll, 21);

    expect(pooled.refused.filter((r) => r.voter === 'v1').length).toBe(2);
    expect(pooled.refused.filter((r) => r.voter === 'v1').every((r) => /two different final votes/.test(r.reason))).toBe(
      true,
    );
    expect(pooled.blocks.flatMap((b) => b.body.voters)).not.toContain('v1');
    expect(pooled.blocks.flatMap((b) => b.body.voters)).toEqual(['v2', 'v3', 'v4']);
  },
);

keeps(
  'E3',
  'tally refuses a block that names one voter twice',
  () => {
    const cast = castElection({ v1: 'asha', v2: 'bimal', v3: 'bimal' });
    let log = cast.log
      .append(stamp('t1', EID, 'polls_closed', 28))
      .append(stamp('t2', EID, 'polls_closed', 28));
    for (const h of HOLDERS.slice(0, 2)) log = log.append(h.release(log, 28));
    const roll = ['v1', 'v2', 'v3'];
    const before = tally(log, ELECTION, EID, roll);
    expect(sum(before?.counts.chair ?? {})).toBe(3);
    // The validation door refuses such a block on arrival; the count path refuses it too, so a
    // block that reached the log by any other route still cannot double-count v1.
    const twice = block(['v1', 'v1', 'v2'], 25);
    const t = tally(log.append(twice).appendAll(stamps(twice.id, 22)), ELECTION, EID, roll);
    expect(sum(t?.counts.chair ?? {})).toBe(3);
    expect(t?.excluded.some((x) => x.block === twice.id && /a voter appears twice/.test(x.reason))).toBe(
      true,
    );
  },
);

keeps(
  'E4',
  'a block timestamped by a quorum of TSAs is judged by its token time, not its stamp',
  () => {
    const cast = castElection({ v1: 'asha', v2: 'bimal', v3: 'bimal' });
    let log = cast.log
      .append(stamp('t1', EID, 'polls_closed', 28))
      .append(stamp('t2', EID, 'polls_closed', 28));
    for (const h of HOLDERS.slice(0, 2)) log = log.append(h.release(log, 28));
    const roll = ['v1', 'v2', 'v3'];

    // Stamped after the witnessed close (29 > 28) but tokened at 27 by two declared TSAs: the
    // time check passes, so the only refusal left is the duplicate voter.
    const late = block(['v1', 'v2', 'v3'], 29);
    const withTokens = log
      .append(late)
      .append(stampBlock('t1', late.id, 27))
      .append(stampBlock('t2', late.id, 27));
    const t1 = tally(withTokens, ELECTION, EID, roll);
    expect(
      t1?.excluded.some((x) => x.block === late.id && /already counted/.test(x.reason)),
    ).toBe(true);

    // Stamped before the close (25) but tokened after it (29): excluded on time alone.
    const early = block(['v1', 'v2', 'v3'], 25);
    const t2 = tally(
      log.append(early).append(stampBlock('t1', early.id, 29)).append(stampBlock('t2', early.id, 29)),
      ELECTION,
      EID,
      roll,
    );
    expect(
      t2?.excluded.some((x) => x.block === early.id && /outside the casting period/.test(x.reason)),
    ).toBe(true);
  },
);

keeps(
  'E4',
  'the sweeper work list is exactly the blocks this TSA has not stamped',
  () => {
    const cast = castElection({ v1: 'asha', v2: 'bimal', v3: 'bimal' });
    const extra = block(['v1', 'v2', 'v3'], 25);
    const log = cast.log.append(extra);
    expect(unstampedBlocks(log, EID, 't1')).toContain(extra.id);
    const stamped = log.append(stampBlock('t1', extra.id, 26));
    expect(unstampedBlocks(stamped, EID, 't1')).not.toContain(extra.id);
    expect(unstampedBlocks(stamped, EID, 't2')).toContain(extra.id);
  },
);
