/**
 * The stack selector's shared half (ADR-0010 §2, §3; plan 7.5): which boxes a daemon or the script
 * runner runs on. `cosys` is the default stack (SQLite storage; the loopback relay courier between
 * daemons, an in-process hub inside one process). `bridge` is GotChoices' stack behind vt's own box
 * interfaces (Quereus storage, the libp2p courier), opened in `src/bridge/stacks.ts`: the one folder
 * that may import a GotChoices package. Swapping stacks must change no answer (ADR-0010 §4, laws
 * K1, K2); `test/diff/three-way.test.ts` runs the same scripts over both against upstream's recording.
 *
 * @module
 */

import { openSqliteStorage } from './sqlite';
import type { StorageBox } from './storage';

/** The stacks a daemon or the script runner can run on. */
export type Stack = 'cosys' | 'bridge';

/** Every stack name, for a usage text or a refusal. */
export const STACKS: readonly Stack[] = ['cosys', 'bridge'];

/** The stack a value names, or null when it names none. */
export function parseStack(value: unknown): Stack | null {
  return value === 'cosys' || value === 'bridge' ? value : null;
}

/** A storage box opened for one stack, with the close its owner calls at stop. */
export interface OpenStorage<B = unknown> {
  readonly box: StorageBox<B>;
  close(): void;
}

/** Opens the CoSys stack's storage box at `path` (a file, or `:memory:`). */
export function openCosysStorage<B = unknown>(
  path: string,
  clock: () => number = Date.now,
): OpenStorage<B> {
  const s = openSqliteStorage<B>(path, clock);
  return { box: s.box, close: () => s.close() };
}
