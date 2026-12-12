import { describe, test } from 'vitest';

/**
 * Whether this run skips vt's two recording tests: the differential run against
 * `upstream/read-verbs.json` and the ratchet's check that every bisimilar verb has an answer in it
 * (founder, 2026-12-12; ADR-12 §Test tooling).
 *
 * The pre-push hook (`scripts/git-hooks/pre-push`) sets `VT_RECORDING_TESTS=skip` when the branch
 * changes nothing under `apps/vt` since it left `origin/main`: those tests compare vt with a recorded
 * transcript that only a vt change can make stale, and a vt merge on main had broken every other
 * branch's hook with them. Any other value, or none (CI, a direct run), runs them, and a live or
 * recording run (`VT_DIFF_LIVE`, `VT_DIFF_RECORD`) is never skipped.
 */
export const SKIP_RECORDING =
  process.env.VT_RECORDING_TESTS === 'skip' &&
  process.env.VT_DIFF_LIVE !== '1' &&
  process.env.VT_DIFF_RECORD !== '1';

/** `describe` and `test` that skip in that case. */
export const describeRecorded = describe.skipIf(SKIP_RECORDING);
export const testRecorded = test.skipIf(SKIP_RECORDING);

/**
 * Says, once per file, which test was skipped and why. Straight to stderr: Vitest's default
 * reporter keeps a passing file's console output to itself.
 */
export function sayWhySkipped(what: string): void {
  if (SKIP_RECORDING)
    process.stderr.write(
      `vt: skipped ${what}: VT_RECORDING_TESTS=skip (the pre-push hook found no change under apps/vt on this branch)\n`,
    );
}
