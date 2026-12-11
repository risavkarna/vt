/**
 * Officer `revise-user` (verbs track 2), with upstream's arguments, order of checks, refusals and
 * answer (`vote-cli` `user-verbs.ts` `runReviseUser`, `workflows` `user-keys.ts` `reviseUser`, read
 * at a8b3835): a new name for this officer's user, signed with the token. vt writes it as a user
 * record that supersedes the live one; nothing is overwritten.
 *
 * @module
 */

import { targets, type Rec } from '@cosys/meta';

import { USER, key } from '../concepts';
import type { Answer } from '../ctl/protocol';
import type { Peer, Registry } from '../daemon/peer';
import { record } from '../records';
import { Signer } from '../signing';
import { validate } from '../validation';
import { TokenRefused } from '../vault';
import { approvalFile } from './elections';
import { assertTestParty, directoryOf, held, openNetwork, pickArgs } from './officer';
import { tokenRefused, verbRefusal } from './refusals';

type Json = Readonly<Record<string, unknown>>;

/** Upstream's `PERSON_TEXT_RE`. */
const PERSON_TEXT = /^[\p{L}\p{N} .,'()&-]{1,80}$/u;

/** A user's live record in a network: the one no later record of it supersedes. */
export function liveUser(records: readonly Rec[], user: string, network: string): Rec | undefined {
  const mine = records.filter(
    (r) =>
      r.concept === key(USER) &&
      (r.body as Json).id === user &&
      (r.body as Json).network === network,
  );
  const gone = new Set(mine.flatMap((r) => targets(r, 'supersedes')));
  return mine.filter((r) => !gone.has(r.id)).sort((a, b) => b.stamp - a.stamp)[0];
}

async function reviseUser(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const a = args as Json;
  pickArgs(args, ['network', 'name', 'tokenFile', 'approvalToken']);
  assertTestParty(peer);
  if (typeof a.name !== 'string' || !PERSON_TEXT.test(a.name)) throw verbRefusal('name-required');
  const name = a.name;
  const tokenFile = approvalFile(a);
  const { net, log, me } = await openNetwork(peer, a.network);
  const network = String((net.body as Json).id);
  const current = liveUser(log.records(), me, network);
  if (!current) throw verbRefusal('user-unknown');
  if (peer.vault.publicKey() !== null) peer.authPrompts++;
  let secret: Uint8Array;
  try {
    ({ secret } = peer.vault.key(tokenFile));
  } catch (e) {
    if (e instanceof TokenRefused) throw tokenRefused(e.operation);
    throw e;
  }
  try {
    const revision = record({
      concept: key(USER),
      author: me,
      stamp: Date.now(),
      entity: current.entity,
      refs: [{ role: 'supersedes', target: current.id }],
      body: { ...(current.body as Json), name },
    });
    const signed = new Signer(me, 'person', secret).sign(revision);
    peer.authPrompts++;
    const all = await held(peer);
    if (validate(signed, all, { concepts: peer.concepts, directory: directoryOf(all) }) !== 'valid')
      throw verbRefusal('user-invalid');
    await peer.storage.append(signed);
    return { name, signatures: 1, ms: Math.round(performance.now() - began) };
  } finally {
    secret.fill(0);
  }
}

export const USER_REVISION_VERBS: Registry = { 'revise-user': reviseUser };
