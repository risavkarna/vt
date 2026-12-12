/**
 * Signature tasks (plan 2.1, third slice): what waits on an officer's signature, as upstream's
 * `SignatureTasksEngine.getRequestedSignatures` and `getTaskSigningStatus` list it for `vt officer
 * tasks` and `task-sign`. vt keeps no task row: a task is read from the records. An officer has an
 * admin task for each `rad` session on an administration change when the change needs more than
 * one signature, they hold `rad` in the administration the session opened under, and they neither
 * opened it nor cosigned it. Upstream fans out one task row per other holder when the change is
 * proposed; this read gives the same list.
 *
 * @module
 */

import { targets, type Rec } from '@cosys/meta';

import { ADMIN, ADMIN_PROPOSAL, SIGNING_SESSION, key } from '../concepts';
import { canonicalJson, sha256 } from '../records';
import { RAD, holdersOf, quorumOf, signersOf, thresholdOf } from './admin';

type Body = Readonly<Record<string, unknown>>;
const bodyOf = (r: Rec): Body => r.body as Body;

/** Upstream's `SIGNATURE_TASK_KEY_RE`. */
export const TASK_KEY = /^[a-z][a-z-]{0,31}-[0-9a-f]{16}$/;

/** Upstream's `SigningStatus`, as `tasks` shows it. */
export interface SigningStatus {
  readonly threshold: number;
  readonly signatures: number;
  /** Holders with the task who have not signed. */
  readonly openTasks: number;
  /** The next administration is written. */
  readonly reached: boolean;
  /** Not reached, and too few holders are left to reach it. */
  readonly unreachable: boolean;
}

export interface Task {
  readonly key: string;
  readonly signatureType: 'admin';
  readonly session: Rec;
  readonly proposal: Rec;
  readonly status: SigningStatus;
}

/** A task's key: its kind and the first 16 hex of the hash of what it is, as upstream names one. */
export const taskKey = (session: Rec, user: string): string =>
  `admin-${sha256(canonicalJson({ signatureType: 'admin', session: session.id, userId: user })).slice(0, 16)}`;

/** The admin tasks open for `user` in these records, in key order. */
export function adminTasks(records: readonly Rec[], user: string): Task[] {
  const out: Task[] = [];
  for (const s of records) {
    if (s.concept !== key(SIGNING_SESSION) || bodyOf(s).scope !== RAD) continue;
    const proposal = records.find((p) => p.id === targets(s, 'subject')[0]);
    if (!proposal || proposal.concept !== key(ADMIN_PROPOSAL)) continue;
    const generation = records.find(
      (a) =>
        a.concept === key(ADMIN) &&
        bodyOf(a).authority === bodyOf(s).authority &&
        bodyOf(a).effectiveAt === bodyOf(s).admin,
    );
    if (!generation) continue;
    const threshold = thresholdOf(generation, RAD);
    const holders = holdersOf(records, generation, RAD);
    if (threshold <= 1 || !holders.includes(user) || s.author === user) continue;
    const signers = signersOf(records, s);
    const k = taskKey(s, user);
    if (signers.includes(user)) continue;
    const signatures = quorumOf(holders, signers);
    const openTasks = holders.filter((h) => h !== s.author && !signers.includes(h)).length;
    const reached = records.some(
      (a) => a.concept === key(ADMIN) && targets(a, 'enacts').includes(proposal.id),
    );
    out.push({
      key: k,
      signatureType: 'admin',
      session: s,
      proposal,
      status: {
        threshold,
        signatures,
        openTasks,
        reached,
        unreachable: !reached && signatures + openTasks < threshold,
      },
    });
  }
  return out.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}
