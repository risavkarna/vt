/**
 * What the ratchet compares a branch's spec with (founder's coordinator, 2026-12-12).
 *
 * The ratchet holds that a law kept and a verb made bisimilar stay so. It used to read the spec
 * at `origin/main`, so a branch that had not yet merged a vt change from main failed it for verbs
 * main had gained since, though nothing on the branch had changed them; any branch, vt or not,
 * could fail when a vt PR landed while its hook ran. It now reads the spec where the branch left
 * main (`git merge-base HEAD origin/main`), so it judges only what the branch itself changed.
 * Merging main brings the newer verbs in, and the ratchet then holds them too.
 *
 * `VT_RATCHET_BASE` still names a base outright. Where git or `origin/main` is not at hand (a
 * packed tarball), the base is `origin/main` as before, and the spec lookups find nothing.
 */

import { execFileSync } from 'node:child_process';

export const MAIN = 'origin/main';

/**
 * The environment without git's own variables. A hook runs with `GIT_DIR` (and in a worktree
 * more) set, and a git that inherits them ignores its `cwd` and works on the repository that ran
 * the hook (2026-12-12: this file's test, run inside the pre-push hook, committed into the real
 * repository and set its `core.bare`). Every git this module or its test starts finds its
 * repository from `cwd` alone.
 */
export function gitEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('GIT_')) env[k] = v;
  return { ...env, ...extra };
}

/** The commit where HEAD left `origin/main`, or `null` where git cannot say. */
export function mergeBase(cwd: string, main: string = MAIN): string | null {
  try {
    const sha = execFileSync('git', ['merge-base', 'HEAD', main], {
      cwd,
      env: gitEnv(),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return sha.length > 0 ? sha : null;
  } catch {
    return null;
  }
}

/** The base: `VT_RATCHET_BASE` if set, else the merge-base, else `origin/main`. */
export function ratchetBase(override: string | undefined, base: () => string | null): string {
  if (override !== undefined && override.length > 0) return override;
  return base() ?? MAIN;
}
