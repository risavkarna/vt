import type { Formation } from '../../src/election/pool';

/** A formation of these votes, written by `author` whoever the first voter is. */
export const formed = (
  entries: readonly { readonly vote: string; readonly voter: string }[],
  author: string,
  stamp: number,
): Formation => ({
  votes: entries.map((e) => e.vote).sort(),
  voters: entries.map((e) => e.voter).sort(),
  author,
  stamp,
});
