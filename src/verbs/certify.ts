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
import { openConfigElection, pick, party } from './elections';

async function certifications(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const a = pick(args, ['network', 'election']);
  party(peer);
  const { election } = await openConfigElection(peer, a);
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
