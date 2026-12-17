/**
 * The officer's ceremony index keeps the log's answers whatever order records reach it in: the
 * first key in the log's order holds a name, the latest decision decides, the first challenge of a
 * step is the one its answer counts against, and a retracted or superseded association is gone.
 */

import type { Rec } from '@cosys/meta';
import { describe, expect, it } from 'vitest';

import {
  ASSOCIATION,
  ATTESTATION_ANSWER,
  ATTESTATION_CHALLENGE,
  RETRACTION,
  USER_KEY,
  key,
} from '../../src/concepts';
import { CeremonyIndex } from '../../src/verbs/ceremony-index';

const rec = (
  id: string,
  concept: string,
  stamp: number,
  body: Record<string, unknown>,
  refs: { role: string; target: string }[] = [],
): Rec => ({ id, concept, author: 'o1', stamp, entity: id, refs, body }) as unknown as Rec;

describe('the ceremony index', () => {
  it('holds the first key in the log’s order for a name, whichever arrives first', () => {
    const early = rec('a1', key(USER_KEY), 10, { user: 'u1', key: 'k-early' });
    const late = rec('a2', key(USER_KEY), 20, { user: 'u1', key: 'k-late' });
    for (const order of [
      [early, late],
      [late, early],
    ]) {
      const ix = new CeremonyIndex();
      ix.add([order[0]!]);
      // Read the directory between the two, so the second must change what was built.
      ix.directory();
      ix.syncDirectory();
      ix.add([order[1]!]);
      expect(ix.directory().get('u1')?.key).toBe('k-early');
      expect(ix.syncDirectory().get('u1')?.key).toBe('k-early');
    }
  });

  it('counts a step answered only through its first challenge', () => {
    const c1 = rec('c1', key(ATTESTATION_CHALLENGE), 10, {}, [{ role: 'of', target: 's1' }]);
    const c2 = rec('c2', key(ATTESTATION_CHALLENGE), 20, {}, [{ role: 'of', target: 's1' }]);
    const answer = rec('x2', key(ATTESTATION_ANSWER), 30, {}, [{ role: 'answers', target: 'c2' }]);
    const step = rec('s1', 'step', 5, {});
    expect(new CeremonyIndex().add([c2, answer, c1]).answeredStep(step)).toBe(false);
    expect(new CeremonyIndex().add([c2, answer]).answeredStep(step)).toBe(true);
  });

  it('counts an association gone once retracted or superseded, in any order', () => {
    const a1 = rec('a1', key(ASSOCIATION), 10, {});
    const a2 = rec('a2', key(ASSOCIATION), 20, {}, [{ role: 'supersedes', target: 'a1' }]);
    const a3 = rec('a3', key(ASSOCIATION), 30, {});
    const gone = rec('r1', key(RETRACTION), 40, {}, [{ role: 'retracts', target: 'a3' }]);
    for (const order of [
      [a1, a2, a3, gone],
      [gone, a3, a2, a1],
      [a2, gone, a1, a3, a3],
    ])
      expect(new CeremonyIndex().add(order).associations).toBe(1);
  });
});
