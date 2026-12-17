/**
 * The voter's `results` (plan track 5), upstream's `vote-cli` `verbs/voter/results.ts`
 * `runVoterResults`, read at a8b3835: the officer's results read (`results.ts`, the same
 * `readAgreedResults`) behind the voter's own argument checks and refusal message. It needs no
 * token and no party, and its answer carries ids, counts, booleans, root prefixes and hashes only.
 *
 * Laws: F5 (every party reads the same count from the same records), H7 (no option code or key
 * in the answer).
 *
 * @module
 */

import type { Answer } from '../ctl/protocol';
import type { Peer, Registry } from '../daemon/peer';
import { voterRefusal } from './join';
import { Refusal } from './refusals';
import { PenLog } from '@cosys/meta';

import { userIdOf } from '../governance/found';
import { resultsVerb } from './results';
import { networkArg, pick } from './voter-reads';
import { held } from './officer';

const everything = async (peer: Peer): Promise<PenLog> => await held(peer);
const ELECTION_ID = /^[A-Za-z0-9._-]{1,128}$/;
const OPENS = new Set(['network-unknown', 'network-not-open', 'authority-unreadable']);
/** The codes upstream's `readAgreedResults` refuses with, rather than its argument checks. */
const READS = /^(results-|publication-unverified$|election-mismatch$|engine-unknown$)/;
const ARGS = ['network', 'election', 'waitMs', 'requirePublished', 'expectedFiles', 'needleFile'];

async function results(peer: Peer, args: Answer): Promise<Answer> {
  const a = pick(args, ARGS);
  networkArg(a);
  const e = a.election;
  if (typeof e !== 'string' || e.length === 0) throw voterRefusal('election-required');
  if (!ELECTION_ID.test(e)) throw voterRefusal('bad-arg');
  try {
    // A voter holds its own block alone (interest sets, voter blocks); to recount, it fetches
    // the election's counted records from the officers it joined through, through its door.
    const pub = peer.vault.publicKey();
    return await resultsVerb(peer, args, async (election, network, leftMs) => {
      if (pub === null) return;
      await peer.cadre.fetch(network, userIdOf(pub), election, () => everything(peer), leftMs);
    });
  } catch (x) {
    // The same read and refusals as the officer's, as the voter names them.
    // A network this peer cannot open is the voter's `network-not-open` (`openVoterNetwork`).
    if (x instanceof Refusal && x.name === 'VerbRefusal') {
      if (OPENS.has(x.code)) throw voterRefusal('network-not-open');
      // The read's own refusals keep upstream's `ResultsAgreementError` message.
      if (READS.test(x.code))
        throw new Refusal('VerbRefusal', x.code, `results refused (${x.code})`);
      throw voterRefusal(x.code);
    }
    throw x;
  }
}

export const VOTER_RESULTS_VERBS: Registry = { results };
