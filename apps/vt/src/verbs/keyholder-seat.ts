/**
 * The keyholder's seat verbs (plan track 4): `accept` and `decline`, with upstream's arguments,
 * order of checks, refusals and answers (`vote-cli` `keyholder/accept.ts`, `status-verbs.ts`
 * `decline`, `keyholder-args.ts`, and `workflows` `keyholder-accept.ts`, `invite-send.ts`,
 * `invite-share.ts`, read at a8b3835).
 *
 * The seat's share comes from a 0600 file. Its invitation is found by the share's key among the
 * network's records, and must still stand (`src/governance/invite.ts` `standingAt`). A decline is an
 * answer signed with the share's one-time key, with no token. An accept opens the keyholder's own key
 * under the token, writes the keyholder's user and key records in the network if it has none, then
 * the answer that names that user, signed with the share's key.
 *
 * @module
 */

import { bytesToHex, hexToBytes, signingPublicKey } from '@cosys/crypto';
import type { Rec } from '@cosys/meta';

import { INVITATION, INVITATION_ANSWER, USER, USER_KEY, key } from '../concepts';
import type { Answer } from '../ctl/protocol';
import type { Peer, Registry } from '../daemon/peer';
import { KEYHOLDER_INVITE, type KeyholderInvitationBody } from '../election/keyholders';
import { KEY_LIFETIME_MS, MEMBER_KEY, userIdOf } from '../governance/found';
import { answerRecord, chainsOf, inviteKeyPair, standingAt } from '../governance/invite';
import { record } from '../records';
import { readPrivate } from '../secret-files';
import { Signer } from '../signing';
import { validate } from '../validation';
import { TokenRefused } from '../vault';
import { keyholderArgs, keyholderRefusal } from './authority-join';
import { directoryOf, held, networkByHash } from './officer';
import { Refusal } from './refusals';

type Json = Readonly<Record<string, unknown>>;

const MAX_SEAT_SHARE_BYTES = 4096;
const HEX64 = /^[0-9a-f]{64}$/i;
const TYPES = ['au', 'of', 'k', 'r'];
const SHARE_FILE_CODES: Readonly<Record<string, string>> = {
  mode: 'share-file-mode',
  owner: 'share-file-owner',
  'not-file': 'share-file-not-file',
  'too-large': 'share-file-size',
};

/** Upstream's `readSeatShareFile`. */
function readShareFile(verb: string, path: string): string {
  const got = readPrivate(path, MAX_SEAT_SHARE_BYTES);
  if (got === null) throw keyholderRefusal(verb, 'share-file-missing');
  if (typeof got === 'object')
    throw keyholderRefusal(verb, SHARE_FILE_CODES[got.fault] ?? 'share-file-unreadable');
  const text = got.trim();
  if (text.length === 0) throw keyholderRefusal(verb, 'share-file-empty');
  return text;
}

interface Share {
  readonly invitePrivate: string;
  readonly inviteKey: string;
  readonly type?: string;
}

/** Upstream's `parseInviteShare`, over vt's invitation keys. */
function parseShare(text: string): Share | undefined {
  const derive = (secret: string): string | undefined => {
    if (!HEX64.test(secret)) return undefined;
    return bytesToHex(signingPublicKey(hexToBytes(secret.toLowerCase())));
  };
  if (HEX64.test(text)) {
    const inviteKey = derive(text);
    return inviteKey ? { invitePrivate: text, inviteKey } : undefined;
  }
  let obj: unknown;
  try {
    obj = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof obj !== 'object' || obj === null) return undefined;
  const rec = obj as Json;
  if (typeof rec.invitePrivate !== 'string') return undefined;
  const inviteKey = derive(rec.invitePrivate);
  if (!inviteKey) return undefined;
  if (
    rec.inviteKey !== undefined &&
    (typeof rec.inviteKey !== 'string' || rec.inviteKey.toLowerCase() !== inviteKey)
  )
    return undefined;
  return {
    invitePrivate: rec.invitePrivate,
    inviteKey,
    ...(typeof rec.type === 'string' && TYPES.includes(rec.type) ? { type: rec.type } : {}),
  };
}

/** Upstream's `openKeyholderEngines`: the network by hash, or `network-not-open`. */
export async function openKeyholderNetwork(peer: Peer, verb: string, hash: string) {
  if (!peer.recentNetworks.includes(hash)) throw keyholderRefusal(verb, 'network-not-open');
  const log = await held(peer);
  const net = networkByHash(log, hash);
  if (!net) throw keyholderRefusal(verb, 'network-not-open');
  return { log, net };
}

/** Upstream's `resolveInviteFromShare` for a seat: the live head of its invitation. */
function seatOf(verb: string, records: readonly Rec[], text: string): { head: Rec; share: Share } {
  const share = parseShare(text);
  if (!share) throw keyholderRefusal(verb, 'malformed');
  if (share.type !== undefined && share.type !== KEYHOLDER_INVITE)
    throw keyholderRefusal(verb, 'wrong-type');
  const chain = chainsOf(records).find(
    (c) =>
      c.inviteKey === share.inviteKey &&
      (c.versions[0]!.body as KeyholderInvitationBody).type === KEYHOLDER_INVITE,
  );
  const standing = chain ? standingAt(records, chain, Date.now()) : { status: 'not-found' };
  switch (standing.status) {
    case 'live':
      return { head: (standing as { head: Rec }).head, share };
    case 'answered':
      throw keyholderRefusal(verb, 'already-answered');
    case 'no-longer-valid':
      throw keyholderRefusal(verb, 'no-longer-valid');
    default:
      throw keyholderRefusal(verb, 'not-found');
  }
}

/** Writes records after checking each against the store, or refuses with `code`. */
async function write(
  peer: Peer,
  verb: string,
  records: readonly Rec[],
  code: string,
  signer?: { id: string; key: string },
) {
  let all = await held(peer);
  for (const r of records) {
    if (
      validate(r, all, { concepts: peer.concepts, directory: directoryOf(all, signer) }) !== 'valid'
    )
      throw keyholderRefusal(verb, code);
    all = all.append(r);
  }
  for (const r of records) await peer.storage.append(r);
}

const SEAT_SPEC = {
  network: { kind: 'network', required: true },
  shareFile: { kind: 'abs-path', required: true },
} as const;

async function decline(peer: Peer, args: Answer): Promise<Answer> {
  const began = Date.now();
  keyholderArgs('decline', args, SEAT_SPEC);
  const text = readShareFile('decline', args.shareFile as string);
  const { log } = await openKeyholderNetwork(peer, 'decline', args.network as string);
  const { head, share } = seatOf('decline', log.records(), text);
  const { signer } = inviteKeyPair(hexToBytes(share.invitePrivate.toLowerCase()));
  await write(peer, 'decline', [signer.sign(answerRecord(head, undefined, Date.now()))], 'unknown');
  return { declined: true, ms: Date.now() - began };
}

async function accept(peer: Peer, args: Answer): Promise<Answer> {
  const began = Date.now();
  keyholderArgs('accept', args, {
    ...SEAT_SPEC,
    tokenFile: { kind: 'abs-path' },
    waitMs: { kind: 'int', min: 0, max: 600_000 },
  });
  const before = peer.authPrompts;
  try {
    return await accepting(peer, args, began, before);
  } catch (e) {
    // Upstream's `measureUnwraps`: a refusal says what the call cost in key openings.
    if (e instanceof Refusal && e.name === 'KeyholderVerbError')
      throw new Refusal(e.name, e.code, `${e.text} unwraps=${peer.authPrompts - before}`, e.causes);
    throw e;
  }
}

async function accepting(peer: Peer, args: Answer, began: number, before: number): Promise<Answer> {
  const text = readShareFile('accept', args.shareFile as string);
  // Upstream's `withKeyholderApproval`: with no token, the vault refuses at its first use.
  const tokenFile = typeof args.tokenFile === 'string' ? args.tokenFile : undefined;
  const { log, net } = await openKeyholderNetwork(peer, 'accept', args.network as string);
  const { head, share } = seatOf('accept', log.records(), text);
  const seat = head.body as KeyholderInvitationBody;
  if (head.author === userIdOf(peer.vault.publicKey() ?? ''))
    throw keyholderRefusal('accept', 'self-invite');
  const answered = (r: Rec): boolean =>
    r.concept === key(INVITATION) &&
    (r.body as KeyholderInvitationBody).type === KEYHOLDER_INVITE &&
    (r.body as KeyholderInvitationBody).election === seat.election;
  if (tokenFile === undefined) throw keyholderRefusal('accept', 'auth-denied');
  // Upstream's join keeps the member key at rest, so a seat costs no key openings after it.
  let secret: Uint8Array;
  try {
    ({ secret } = peer.vault.key(tokenFile));
  } catch (e) {
    if (e instanceof TokenRefused) throw keyholderRefusal('accept', 'auth-denied');
    throw e;
  }
  try {
    const pub = bytesToHex(signingPublicKey(secret));
    const me = userIdOf(pub);
    const network = String((net.body as Json).id);
    const records = log.records();
    // One seat per election on a device.
    const mine = records.filter(
      (r) =>
        r.concept === key(INVITATION_ANSWER) &&
        (r.body as Json).user === me &&
        records.some((i) => i.id === (r.refs[0]?.target ?? '') && answered(i)),
    );
    if (mine.length > 0) throw keyholderRefusal('accept', 'seat-already-held');
    const now = Date.now();
    const own: Rec[] = [];
    if (!records.some((r) => r.concept === key(USER) && (r.body as Json).id === me)) {
      const user = record({
        concept: key(USER),
        author: me,
        stamp: now,
        entity: `network/${network}/user/${me}`,
        body: { id: me, name: seat.name, network },
      });
      const userKey = record({
        concept: key(USER_KEY),
        author: me,
        stamp: now,
        entity: `network/${network}/user/${me}/key/${pub}`,
        refs: [{ role: 'of', target: user.id }],
        body: { user: me, network, type: MEMBER_KEY, key: pub, expiration: now + KEY_LIFETIME_MS },
      });
      const signer = new Signer(me, 'person', secret);
      own.push(signer.sign(user), signer.sign(userKey));
    }
    const { signer: invitee } = inviteKeyPair(hexToBytes(share.invitePrivate.toLowerCase()));
    own.push(invitee.sign(answerRecord(head, me, now)));
    await write(peer, 'accept', own, 'unknown', { id: me, key: pub });
    return {
      accepted: true,
      userId8: me.slice(0, 8),
      election8: seat.election.slice(0, 8),
      acceptUnwraps: peer.authPrompts - before,
      attempts: 1,
      ms: Date.now() - began,
    };
  } finally {
    secret.fill(0);
  }
}

export const KEYHOLDER_SEAT_VERBS: Registry = { accept, decline };
