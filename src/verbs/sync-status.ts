/**
 * Officer `sync-status` (plan 2.1), with upstream's arguments and answer
 * (`vote-cli/src/verbs/officer/sync-verbs.ts`, read at a8b3835): the Authority app's sync chip,
 * how many of this peer's own writes no other member holds yet. Upstream attaches a tracker to the
 * daemon's node on the first call and counts from then; so does vt, per daemon. vt's daemons do
 * not yet learn which records another member holds, so every record this peer wrote since the
 * first call counts as unshared, and none as unfollowed.
 *
 * @module
 */

import type { Answer } from '../ctl/protocol';
import type { Peer } from '../daemon/peer';
import { userIdOf } from '../governance/found';
import { assertTestParty, pickArgs } from './officer';

/** When each daemon's tracker was attached, by its peer: the count of records it held then. */
const attached = new WeakMap<Peer, number>();

async function syncStatus(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  pickArgs(args, []);
  assertTestParty(peer);
  const held = await peer.storage.log();
  const pub = peer.vault.publicKey();
  const me = pub === null ? null : userIdOf(pub);
  const mine = (n: number): number => held.slice(n).filter((r) => r.author === me).length;
  const at = attached.get(peer);
  const attachedNow = at === undefined;
  if (attachedNow) attached.set(peer, held.length);
  return {
    attachedNow,
    unshared: attachedNow ? 0 : mine(at),
    unfollowed: 0,
    ms: Math.round(performance.now() - began),
  };
}

export const SYNC_VERBS = { 'sync-status': syncStatus };
