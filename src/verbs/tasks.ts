/**
 * `vt officer tasks` (plan 2.1, third slice), with upstream's arguments, refusals and answer
 * (`vote-cli/src/verbs/officer/tasks.ts`): what waits on this officer's signature
 * (`src/governance/tasks.ts`), each task's key, its kind and its session's progress. A session that
 * can no longer reach its threshold is hidden and counted, as upstream hides it. With `--authority`
 * it also lists the device requests waiting on the officer; registrations come with track 3, so
 * that list is empty here. A read: no token, no write.
 *
 * @module
 */

import type { Answer } from '../ctl/protocol';
import type { Peer, Registry } from '../daemon/peer';
import { adminTasks } from '../governance/tasks';
import { assertTestParty, openNetwork, pickArgs } from './officer';
import { Refusal, networkVerbError } from './refusals';

const TASKS_ARGS = ['network', 'authority'];
const AUTHORITY_ID8 = /^[0-9a-f]{8}$/;

/** Upstream's `IntakeVerbRefusal`, which the intake binding raises. */
const intakeRefusal = (code: string): Refusal =>
  new Refusal('VerbRefusal', code, `intake verb refused (${code})`);

async function tasks(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  pickArgs(args, TASKS_ARGS);
  assertTestParty(peer);
  const { log, net, me } = await openNetwork(peer, args['network']);
  const all = adminTasks(log.records(), me);
  const shown = all.filter((t) => !t.status.unreachable);
  let deviceRequests: Answer[] | null = null;
  if (args['authority'] !== undefined) {
    // Upstream's intake binding: the network's primary authority, by the 8 hex `authority-id` shows.
    const id8 = args['authority'];
    if (typeof id8 !== 'string' || id8 === '') throw intakeRefusal('authority-required');
    if (!AUTHORITY_ID8.test(id8)) throw networkVerbError('bad-authority-id8');
    if (String((net.body as { authority: unknown }).authority).slice(0, 8) !== id8)
      throw networkVerbError('authority-mismatch');
    // Device-change requests come with registration (track 3): none waits on anyone yet.
    deviceRequests = [];
  }
  return {
    tasks: shown.map((t) => ({
      key: t.key,
      signatureType: t.signatureType,
      threshold: t.status.threshold,
      signatures: t.status.signatures,
      openTasks: t.status.openTasks,
      reached: t.status.reached,
    })),
    deviceRequests,
    hidden: all.length - shown.length,
    ms: Math.round(performance.now() - began),
  };
}

export const TASK_VERBS: Registry = { tasks };
