/**
 * The recording of upstream's answers (`test/upstream/read-verbs.json`), and the two facts that
 * make it evidence rather than prose: the commit it was recorded at and the normaliser that wrote
 * it. Each run names its script's hash too, so an answer is tied to the argument lists it came
 * from (ADR-0009, 2026-12-15).
 *
 * @module
 */

import { fileURLToPath } from 'node:url';

import type { Outcome } from './normalise';
import type { Step } from './script';

export interface Transcript {
  /** What the answers came from, in words: the repository, its branch and the commit's short hash. */
  readonly upstream: string;
  /** The commit the answers were recorded at, in full, checked against the clone a live run uses. */
  readonly upstreamCommit: string;
  /** The normaliser that wrote these answers, checked on every replay. */
  readonly normaliser: number;
  readonly note: string;
  readonly runs: {
    readonly seed: number;
    readonly script: readonly Step[];
    /** `scriptHash` of the script above: the argument lists these outcomes belong to. */
    readonly scriptHash: string;
    readonly outcomes: readonly Outcome[];
  }[];
  /** The written-out scripts' runs, by name (`FIXED` in `script.ts`). */
  readonly fixed?: {
    readonly name: string;
    readonly script: readonly Step[];
    readonly scriptHash: string;
    readonly outcomes: readonly Outcome[];
  }[];
}

export const TRANSCRIPT_PATH = fileURLToPath(
  new URL('../upstream/read-verbs.json', import.meta.url),
);
