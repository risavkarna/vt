/**
 * The officer's certification read (plan track 6): `certifications`, with upstream's arguments,
 * refusal order and answer fields (`vote-cli` `election-config-verbs.ts` `runCertifications`, read
 * at a8b3835).
 *
 * A certification names a sealed tally (`src/election/certify.ts`, law E5). The daemon does not
 * count yet, so no daemon's election has one and the read answers an empty list, as upstream does
 * before a tally. `certify-election` is served with the daemon's count: before it, the verb could
 * only refuse, and a served verb must also answer.
 *
 * @module
 */

import type { Answer } from '../ctl/protocol';
import type { Peer, Registry } from '../daemon/peer';
import { ELECTION_ID, currentElection, party } from './elections';
import { openOfficerNetwork } from './officer';
import { verbRefusal } from './refusals';

type Json = Readonly<Record<string, unknown>>;

/** The call's arguments without the colocation label; any other key is `bad-arg`. */
function pick(args: Answer, allowed: readonly string[]): Json {
  const a = Object.fromEntries(Object.entries(args).filter(([k]) => k !== 'peer'));
  if (Object.keys(a).some((k) => !allowed.includes(k))) throw verbRefusal('bad-arg');
  return a;
}

/** Upstream's `openElection` of the configuration verbs: the id's shape first, then the network. */
async function openElection(peer: Peer, a: Json) {
  if (typeof a.election !== 'string' || !ELECTION_ID.test(a.election))
    throw verbRefusal('election-required');
  const { net, log, me } = await openOfficerNetwork(peer, { network: a.network });
  const authority = String((net.body as Json).authority);
  return { log, me, election: currentElection(log, authority, a.election, Date.now()) };
}

async function certifications(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const a = pick(args, ['network', 'election']);
  party(peer);
  const { election } = await openElection(peer, a);
  // No certification of a daemon's election is written before its tally is sealed (see above).
  return {
    electionId: election.body.election,
    certifications: [],
    ms: Math.round(performance.now() - began),
  };
}

export const CERTIFY_VERBS: Registry = {
  certifications,
};
