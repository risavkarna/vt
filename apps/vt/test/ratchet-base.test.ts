/**
 * The ratchet's base is where the branch left main, not main's tip (`support/ratchet-base.ts`).
 *
 * In a throwaway repository: main gains a commit after a branch leaves it, as when a vt PR lands
 * while another branch's pre-push hook runs. The branch's base must stay the commit it left from,
 * so the ratchet judges the branch's own changes and not main's newer ones.
 */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, test } from 'vitest';

import { MAIN, gitEnv, mergeBase, ratchetBase } from './support/ratchet-base';

const repo = mkdtempSync(join(tmpdir(), 'vt-ratchet-base-'));
const git = (...args: string[]): string =>
  execFileSync('git', args, {
    cwd: repo,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    // Never the hook's GIT_DIR: this repository is the throwaway one, found from `cwd`.
    env: gitEnv({
      GIT_AUTHOR_NAME: 'test',
      GIT_AUTHOR_EMAIL: 'test@example.invalid',
      GIT_COMMITTER_NAME: 'test',
      GIT_COMMITTER_EMAIL: 'test@example.invalid',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CEILING_DIRECTORIES: tmpdir(),
    }),
  }).trim();
const commit = (file: string, text: string): string => {
  writeFileSync(join(repo, file), text);
  git('add', file);
  git('commit', '-q', '-m', file);
  return git('rev-parse', 'HEAD');
};

afterAll(() => rmSync(repo, { recursive: true, force: true }));

describe("the ratchet's base", () => {
  test('is where the branch left main, after main has moved on', () => {
    git('init', '-q', '-b', 'main');
    // The repository every later git call works on is the one just made, nowhere else.
    expect(realpathSync(git('rev-parse', '--show-toplevel'))).toBe(realpathSync(repo));
    const left = commit('verbs.md', 'join: partial\n');
    git('checkout', '-q', '-b', 'branch');
    commit('other.md', 'a change of the branch\n');
    git('checkout', '-q', 'main');
    const moved = commit('verbs.md', 'join: bisimilar\n');
    git('update-ref', 'refs/remotes/origin/main', moved);
    git('checkout', '-q', 'branch');

    expect(mergeBase(repo)).toBe(left);
    expect(ratchetBase(undefined, () => mergeBase(repo))).toBe(left);
    // What the ratchet then reads: the spec as the branch found it, not main's newer verb.
    expect(git('show', `${left}:verbs.md`)).toBe('join: partial');
  });

  test('is main itself once the branch has merged main', () => {
    git('merge', '-q', '--no-edit', 'origin/main');
    expect(mergeBase(repo)).toBe(git('rev-parse', 'origin/main'));
  });

  test('is named outright by VT_RATCHET_BASE', () => {
    expect(ratchetBase('abc123', () => 'not this')).toBe('abc123');
    expect(ratchetBase('', () => 'the merge-base')).toBe('the merge-base');
  });

  test('falls back to origin/main where git cannot say', () => {
    expect(mergeBase(tmpdir(), 'refs/remotes/origin/nowhere')).toBeNull();
    expect(ratchetBase(undefined, () => null)).toBe(MAIN);
  });
});
