/**
 * The selective tier's commitment (`election/disclosure.ts`): a disclosure and its hidden digests
 * give back the root, whatever is revealed and in whatever order, and a changed value does not.
 */
import { expect, test } from 'vitest';

import {
  commit,
  disclose,
  leafDigest,
  saltedWith,
  type SelectiveLeaf,
} from '../../src/election/disclosure';

const leaves = saltedWith(new Uint8Array(32).fill(7), 'registrant-1', [
  { name: 'district', value: 'Ilam' },
  { name: 'ward', value: '4' },
  { name: 'occupation', value: 'teacher' },
]);

const rebuilt = (d: { disclosed: SelectiveLeaf[]; hidden: string[] }): string[] =>
  [...d.disclosed.map(leafDigest), ...d.hidden].sort();

test('the root is the same for any order of the leaves', () => {
  expect(commit([...leaves].reverse())).toBe(commit(leaves));
});

test('every disclosure reveals what was named and hides the rest under the same root', () => {
  const sets: string[][] = [
    [],
    ['district'],
    ['district', 'ward'],
    ['district', 'ward', 'occupation'],
    ['nope'],
  ];
  for (const names of sets) {
    const d = disclose(leaves, names);
    expect(d.disclosed.map((l) => l.name).sort()).toEqual(
      leaves
        .map((l) => l.name)
        .filter((n) => names.includes(n))
        .sort(),
    );
    expect(d.disclosed.length + d.hidden.length).toBe(leaves.length);
    expect(rebuilt(d)).toEqual(leaves.map(leafDigest).sort());
  }
});

test('salts differ by field, repeat for the same secret, and change with another', () => {
  expect(new Set(leaves.map((l) => l.salt)).size).toBe(leaves.length);
  const again = saltedWith(new Uint8Array(32).fill(7), 'registrant-1', leaves);
  expect(commit(again)).toBe(commit(leaves));
  expect(commit(saltedWith(new Uint8Array(32).fill(8), 'registrant-1', leaves))).not.toBe(
    commit(leaves),
  );
  expect(commit(saltedWith(new Uint8Array(32).fill(7), 'registrant-2', leaves))).not.toBe(
    commit(leaves),
  );
});

test('a changed value or salt changes the root', () => {
  const root = commit(leaves);
  expect(commit([{ ...leaves[0]!, value: 'Jhapa' }, ...leaves.slice(1)])).not.toBe(root);
  expect(commit([{ ...leaves[0]!, salt: '00'.repeat(32) }, ...leaves.slice(1)])).not.toBe(root);
});
