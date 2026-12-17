/**
 * Whether a ceremony index answers as the whole log does (`src/verbs/ceremony-index.ts`), however
 * the records reach it: the log's own functions give each expected answer, and the index takes the
 * same records shuffled, in small batches.
 *
 * @module
 */

import { PenLog, targets, type Rec } from '@cosys/meta';
import { expect } from 'vitest';

import {
  ASSOCIATION_DECISION,
  ASSOCIATION_REQUEST,
  ATTESTATION_ANSWER,
  ATTESTATION_CHALLENGE,
  key,
} from '../../src/concepts';
import { isCeremonyRequest } from '../../src/election/ceremony';
import { isReassociation } from '../../src/election/reassociation';
import { liveAssociations } from '../../src/election/registrant';
import { userIdOf } from '../../src/governance/found';
import { inviteeOf } from '../../src/governance/invite';
import { CeremonyIndex } from '../../src/verbs/ceremony-index';
import {
  associationStateOf,
  reassociationsOf,
  requestsOf,
  statusOf,
} from '../../src/verbs/intake-ceremony';
import { directoryOf } from '../../src/verbs/officer';

/** A shuffle from a seed, so a failure names the order that broke it. */
export function shuffled<T>(xs: readonly T[], seed: number): T[] {
  const out = [...xs];
  let s = seed >>> 0 || 1;
  for (let i = out.length - 1; i > 0; i--) {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    const j = s % (i + 1);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

const ids = (rs: readonly Rec[]): string[] => rs.map((r) => r.id);

export function indexAnswersAsLog(records: readonly Rec[], authority: string, seed: number): void {
  const log = PenLog.of(records);
  const ix = new CeremonyIndex();
  const order = shuffled(records, seed);
  for (let i = 0; i < order.length; i += 7) ix.add(order.slice(i, i + 7));
  // A record taken twice is taken once.
  ix.add(order.slice(0, 5));

  const requests = requestsOf(log, authority);
  expect(requests.length).toBeGreaterThan(0);
  expect(ids(ix.requestsOf(authority))).toEqual(ids(requests));
  for (const r of requests) {
    expect(ix.statusOf(r)).toBe(statusOf(log, r));
    const first = requests.find((x) => x.body.registrant === r.body.registrant);
    expect(ix.requestOf(authority, r.body.registrant)?.id).toBe(first?.id);
  }
  expect(ids(ix.reassociationsOf(authority))).toEqual(ids(reassociationsOf(log, authority)));

  const asked = log.records().filter((r) => r.concept === key(ASSOCIATION_REQUEST));
  expect(asked.length).toBeGreaterThan(0);
  for (const q of asked) {
    const want = associationStateOf(log, q);
    const got = ix.stateOf(q);
    expect(got.status).toBe(want.status);
    expect(got.decidedAt).toBe(want.decidedAt);
    expect(got.step?.id).toBe(want.step?.id);
  }
  // Every open request the index lists is one whose latest step is not `a` or `r`, and every such
  // request of the authority is listed.
  const ofAuthority = new Set(ids(requests));
  const open = asked.filter(
    (q) =>
      !isReassociation(q) &&
      ofAuthority.has(targets(q, 'of')[0] ?? '') &&
      !['a', 'r'].includes(associationStateOf(log, q).status),
  );
  expect(ix.openAssociations(authority).map((x) => x.q.id)).toEqual(
    ids([...open].sort((a, b) => a.stamp - b.stamp || (a.id < b.id ? -1 : 1))),
  );

  // A step's first challenge, in the log's order, and whether it has its answer.
  for (const step of log.records().filter((r) => r.concept === key(ASSOCIATION_DECISION))) {
    const c = log
      .records()
      .find((r) => r.concept === key(ATTESTATION_CHALLENGE) && targets(r, 'of')[0] === step.id);
    const answered =
      c !== undefined &&
      log
        .records()
        .some((r) => r.concept === key(ATTESTATION_ANSWER) && targets(r, 'answers')[0] === c.id);
    expect(ix.answeredStep(step)).toBe(answered);
  }

  expect(ix.associations).toBe(liveAssociations(log).length);
  expect(ix.challenges).toBe(
    log
      .records()
      .filter(
        (r) =>
          r.concept === key(ASSOCIATION_DECISION) &&
          (r.body as { status?: unknown }).status === 'c',
      ).length,
  );

  // The directories, name by name: `directoryOf`, and `peer-sync`'s, which adds each request's key.
  const base = directoryOf(log);
  const sync = directoryOf(log);
  for (const r of log.records()) {
    const k = (r.body as { key?: unknown }).key;
    if ((isCeremonyRequest(r) || isReassociation(r)) && typeof k === 'string')
      if (r.author === userIdOf(k))
        try {
          sync.add(r.author, k, 'person');
        } catch {
          // the name keeps its key
        }
  }
  const names = new Set<string>();
  for (const r of records) {
    const b = (r.body ?? {}) as Record<string, unknown>;
    for (const f of ['user', 'tsa', 'inviteKey', 'key'])
      if (typeof b[f] === 'string') names.add(String(b[f]));
    names.add(r.author);
    if (typeof b.inviteKey === 'string') names.add(inviteeOf(b.inviteKey));
  }
  const ixBase = ix.directory();
  const ixSync = ix.syncDirectory();
  for (const name of names) {
    expect(ixBase.get(name), name).toEqual(base.get(name));
    expect(ixSync.get(name), name).toEqual(sync.get(name));
  }
}
