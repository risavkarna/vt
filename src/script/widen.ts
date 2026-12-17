/**
 * The whole-election scenario widened to N voters (`scenarios/full-election.json`): its setup and
 * key ceremony as written, then one registration, two officer approvals, a cast and a send per
 * voter, and the count, seals and certification. The growth bench times it; the interest-set law
 * runs it at two sizes.
 *
 * @module
 */

import { readFileSync } from 'node:fs';

import type { Script, Step } from './script';

const base = JSON.parse(
  readFileSync(new URL('../../scenarios/full-election.json', import.meta.url), 'utf8'),
) as Script;
const BASE_VOTERS = new Set(['va', 'vb', 'vc', 'vd']);
const isBaseVoter = (step: Step): boolean => BASE_VOTERS.has(step.as);

export function widened(n: number): Script {
  const voters = Array.from({ length: n }, (_, i) => `v${i + 1}`);
  const parties: Script['parties'] = [
    ...base.parties.filter((p) => !BASE_VOTERS.has(p.name)),
    ...voters.map((name) => ({ name, role: 'voter' as const })),
  ];
  const steps: Step[] = [];
  // Setup and the key ceremony, then one registration and two officer approvals per voter.
  steps.push(...base.steps.slice(0, 20));
  for (const v of voters)
    steps.push({ at: 2, as: v, verb: 'register', args: { election: '$e.election' } });
  steps.push({ at: 3, as: 'o1', verb: 'tasks', args: { election: '$e.election' } });
  for (const v of voters) {
    steps.push({ at: 4, as: 'o1', verb: 'approve', args: { election: '$e.election', voter: v } });
    steps.push({ at: 4, as: 'o2', verb: 'approve', args: { election: '$e.election', voter: v } });
  }
  for (const v of voters)
    steps.push({ at: 5, as: v, verb: 'read-decision', args: { election: '$e.election' } });
  for (const o of ['o1', 'o2'])
    steps.push({ at: 10, as: o, verb: 'roll-final', args: { election: '$e.election' } });
  voters.forEach((v, i) => {
    steps.push({
      at: 11,
      as: v,
      verb: 'cast',
      args: { election: '$e.election', ballot: 'chair', choice: i % 2 ? 'bimal' : 'asha' },
    });
  });
  steps.push({
    at: 20,
    as: 't1',
    verb: 'stamp',
    args: { election: '$e.election', event: 'drafts_close' },
  });
  steps.push({
    at: 20,
    as: 't2',
    verb: 'stamp',
    args: { election: '$e.election', event: 'drafts_close' },
  });
  steps.push({ at: 20, as: 'k3', verb: 'release', args: { election: '$e.election' } });
  for (const v of voters)
    steps.push({ at: 21, as: v, verb: 'send', args: { election: '$e.election', ballot: 'chair' } });
  steps.push({
    at: 23,
    as: voters[0]!,
    verb: 'receipt',
    args: { election: '$e.election', ballot: 'chair' },
  });
  steps.push({ at: 24, as: 'o1', verb: 'tally', args: { election: '$e.election' } });
  for (const t of ['t1', 't2'])
    steps.push({
      at: 30,
      as: t,
      verb: 'stamp',
      args: { election: '$e.election', event: 'polls_closed' },
    });
  for (const k of ['k1', 'k2'])
    steps.push({ at: 30, as: k, verb: 'release', args: { election: '$e.election' } });
  steps.push({ at: 31, as: 'o1', verb: 'tally', args: { election: '$e.election' } });
  steps.push({ at: 31, as: 'o1', verb: 'publish', args: { election: '$e.election' } });
  steps.push({ at: 31, as: voters[0]!, verb: 'results', args: { election: '$e.election' } });
  steps.push({ at: 32, as: 'o3', verb: 'publish', args: { election: '$e.election' } });
  steps.push({ at: 32, as: voters[0]!, verb: 'results', args: { election: '$e.election' } });
  steps.push({
    at: 33,
    as: 'o2',
    verb: 'anchor',
    args: { election: '$e.election', store: 'test-store' },
  });
  steps.push({
    at: 33,
    as: 'o1',
    verb: 'certify-election',
    args: { election: '$e.election', outcome: 'positive', statement: 'counted as published' },
  });
  steps.push({ at: 33, as: 'o3', verb: 'certifications', args: { election: '$e.election' } });
  steps.push({
    at: 34,
    as: 'o2',
    verb: 'certify-election',
    args: { election: '$e.election', outcome: 'positive', statement: 'counted as published' },
  });
  steps.push({ at: 34, as: 'o3', verb: 'certifications', args: { election: '$e.election' } });
  return { parties, steps };
}
