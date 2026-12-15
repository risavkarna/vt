/**
 * The officer's own user and keys (plan 2.1), with upstream's arguments, refusals and answers
 * (`vote-cli/src/verbs/officer/user-verbs.ts` `runUser`, `runAddKey`, `runRevokeKey`, and
 * `workflows/src/authority/user-keys.ts`, read at a8b3835):
 *
 * - `user` reads this officer's user: its name and its live keys by their last 8 hex, which is the
 *   signing key and which the recovery key;
 * - `add-key` adds a key: with `--recovery`, a recovery key the vault makes and keeps sealed under
 *   the same token; without it, a key whose secret half is thrown away at once, as upstream's
 *   AddKeyScreen does;
 * - `revoke-key` revokes a key by its last 8 hex: a `RETRACTION` of its `USER_KEY` record, by the
 *   user. The signing key cannot be revoked.
 * - `replace-signing-key` is refused: a vt user's id is H16 of its signing key (deviation X11), so
 *   replacing the key would make the user a different user and orphan every record it wrote.
 *   Upstream's user id is a random id with a keyring beside it.
 *
 * Each key is a `USER_KEY` record the user signs with the signing key. vt's directory names one key
 * a user signs with, the first it holds, so an added key signs nothing yet.
 *
 * @module
 */

import { bytesToHex, generateSigningKey, signingPublicKey } from '@cosys/crypto';
import { targets, type Rec } from '@cosys/meta';

import { NETWORK, RETRACTION, USER, USER_KEY, key } from '../concepts';
import type { Answer } from '../ctl/protocol';
import type { Peer } from '../daemon/peer';
import { KEY_LIFETIME_MS, MEMBER_KEY } from '../governance/found';
import { record } from '../records';
import { Signer } from '../signing';
import { TokenRefused } from '../vault';
import { APPROVAL_ARGS, approvalOf, officerKey, write } from './admin-change';
import { assertTestParty, openNetwork, pickArgs } from './officer';
import { verbRefusal } from './refusals';
import { liveUser } from './revise-user';

type Body = Readonly<Record<string, unknown>>;
const bodyOf = (r: Rec): Body => r.body as Body;
const TAIL = /^[0-9a-f]{8}$/;
const tail8 = (k: string): string => k.slice(-8);
const ms = (began: number): number => Math.round(performance.now() - began);

/** A user's live keys in a network: neither revoked nor expired, by public key as upstream reads them. */
export function liveKeys(
  records: readonly Rec[],
  user: string,
  network: string,
  now: number,
): Rec[] {
  const revoked = new Set(
    records.filter((r) => r.concept === key(RETRACTION)).flatMap((r) => targets(r, 'retracts')),
  );
  return records
    .filter(
      (r) =>
        r.concept === key(USER_KEY) &&
        bodyOf(r).user === user &&
        bodyOf(r).network === network &&
        !revoked.has(r.id) &&
        (bodyOf(r).expiration as number) > now,
    )
    .sort((a, b) => (String(bodyOf(a).key) < String(bodyOf(b).key) ? -1 : 1));
}

/** The officer's user in the network a call names, or upstream's `user-unknown`. */
async function userOf(
  peer: Peer,
  network: unknown,
): Promise<{ records: readonly Rec[]; me: string; network: string; user: Rec }> {
  const { log, net, me } = await openNetwork(peer, network);
  const id = String(bodyOf(net).id);
  const user = liveUser(log.records(), me, id);
  if (!user) throw verbRefusal('user-unknown');
  return { records: log.records(), me, network: id, user };
}

async function user(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  pickArgs(args, ['network']);
  assertTestParty(peer);
  const { records, me, network, user: u } = await userOf(peer, args['network']);
  const signing = peer.vault.publicKey();
  const recovery = peer.vault.recoveryPublicKey();
  return {
    id8: me.slice(0, 8),
    name: bodyOf(u).name,
    keys: liveKeys(records, me, network, Date.now()).map((k) => ({
      key8: tail8(String(bodyOf(k).key)),
      type: bodyOf(k).type,
      signing: bodyOf(k).key === signing,
      recovery: bodyOf(k).key === recovery,
    })),
    ms: ms(began),
  };
}

/** A key of the user's, as upstream's `userKeyRecord` makes one: a mobile key, ten years on. */
const keyRecord = (u: Rec, me: string, network: string, pub: string, at: number): Rec =>
  record({
    concept: key(USER_KEY),
    author: me,
    stamp: at,
    entity: `network/${network}/user/${me}/key/${pub}`,
    refs: [{ role: 'of', target: u.id }],
    body: { user: me, network, type: MEMBER_KEY, key: pub, expiration: at + KEY_LIFETIME_MS },
  });

async function addKey(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  pickArgs(args, ['network', 'recovery', ...APPROVAL_ARGS]);
  assertTestParty(peer);
  const recovery = args['recovery'];
  if (recovery !== undefined && recovery !== true) throw verbRefusal('bad-arg');
  const token = approvalOf(args);
  // `officerKey` zeroes a carried token once it has opened the key; the recovery key needs it again.
  const again = typeof token === 'string' ? token : Uint8Array.from(token);
  const { me, network, user: u } = await userOf(peer, args['network']);
  const secret = officerKey(peer, token);
  try {
    let pub: string;
    if (recovery === true) {
      if (peer.vault.recoveryPublicKey() !== null) throw verbRefusal('recovery-key-exists');
      try {
        pub = peer.vault.provisionRecovery(again);
      } catch (e) {
        if (e instanceof TokenRefused) throw verbRefusal('token-refused');
        throw e;
      }
    } else {
      const discarded = generateSigningKey();
      pub = bytesToHex(signingPublicKey(discarded));
      discarded.fill(0);
    }
    await write(
      peer,
      [keyRecord(u, me, network, pub, Date.now())],
      new Signer(me, 'person', secret),
    );
    return { added: tail8(pub), recovery: recovery === true, signatures: 1, ms: ms(began) };
  } finally {
    secret.fill(0);
    if (typeof again !== 'string') again.fill(0);
  }
}

async function revokeKey(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  pickArgs(args, ['network', 'key', ...APPROVAL_ARGS]);
  assertTestParty(peer);
  const tail = args['key'];
  if (typeof tail !== 'string' || !TAIL.test(tail)) throw verbRefusal('key-required');
  const token = approvalOf(args);
  const { records, me, network } = await userOf(peer, args['network']);
  const hits = liveKeys(records, me, network, Date.now()).filter(
    (k) => tail8(String(bodyOf(k).key)) === tail,
  );
  if (hits.length === 0) throw verbRefusal('key-unknown');
  if (hits.length > 1) throw verbRefusal('key-ambiguous');
  const target = hits[0]!;
  if (bodyOf(target).key === peer.vault.publicKey()) throw verbRefusal('key-is-signing-key');
  const secret = officerKey(peer, token);
  try {
    const revocation = record({
      concept: key(RETRACTION),
      author: me,
      stamp: Math.max(Date.now(), target.stamp),
      entity: `${target.entity}/retraction`,
      refs: [{ role: 'retracts', target: target.id }],
      body: {},
    });
    await write(peer, [revocation], new Signer(me, 'person', secret));
    return { revoked: tail, signatures: 1, ms: ms(began) };
  } finally {
    secret.fill(0);
  }
}

/**
 * Upstream's `getHistory`, newest first: the user's creation (`C`, but not for the network's
 * founder, whom founding writes without an event) with the keys it was made with, each revision
 * (`R`), each key added later (`AK`) and each key revoked (`RK`).
 */
async function userHistory(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  pickArgs(args, ['network']);
  assertTestParty(peer);
  const { records, me, network } = await userOf(peer, args['network']);
  const users = records.filter(
    (r) => r.concept === key(USER) && bodyOf(r).id === me && bodyOf(r).network === network,
  );
  const created = users.find((r) => targets(r, 'supersedes').length === 0);
  // Upstream writes no creation event for the founder: founding inserts the user row directly.
  const founding = records.find(
    (r) =>
      r.concept === key(NETWORK) &&
      bodyOf(r).id === network &&
      targets(r, 'supersedes').length === 0,
  );
  const founder = founding?.author === me;
  const keys = records.filter(
    (r) => r.concept === key(USER_KEY) && bodyOf(r).user === me && bodyOf(r).network === network,
  );
  const keyIds = new Set(keys.map((k) => k.id));
  const events: { event: string; at: Rec }[] = [
    ...users
      .filter((u) => !(founder && u === created))
      .map((u) => ({ event: u === created ? 'C' : 'R', at: u })),
    ...keys.filter((k) => k.stamp !== created?.stamp).map((k) => ({ event: 'AK', at: k })),
    ...records
      .filter((r) => r.concept === key(RETRACTION) && keyIds.has(targets(r, 'retracts')[0] ?? ''))
      .map((r) => ({ event: 'RK', at: r })),
  ];
  // Upstream reads by sequence: at one stamp, the later write first.
  const order = new Map(records.map((r, i) => [r.id, i]));
  const newest = events
    .sort((a, b) => b.at.stamp - a.at.stamp || order.get(b.at.id)! - order.get(a.at.id)!)
    .slice(0, 200);
  return {
    events: newest.map((e) => ({ event: e.event, timestamp: e.at.stamp })),
    ms: ms(began),
  };
}

/**
 * Upstream's `runReplaceSigningKey` is refused here (deviation X11): vt's user id is H16 of the
 * signing key (`governance/found.ts`), so a new key is a new user, and every record the old user
 * wrote would name a user no peer holds. Upstream keeps a random user id and a keyring beside it;
 * until vt's identity is a stored id, a replacement is a refusal rather than a silent reset.
 */
async function replaceSigningKey(peer: Peer, args: Answer): Promise<Answer> {
  pickArgs(args, ['network', 'authority', ...APPROVAL_ARGS]);
  assertTestParty(peer);
  throw verbRefusal('signing-key-is-user-id');
}

export const USER_KEY_VERBS = {
  'user-history': userHistory,
  user,
  'add-key': addKey,
  'revoke-key': revokeKey,
  'replace-signing-key': replaceSigningKey,
};
