/**
 * The officer invitation verbs (plan 2.1, third slice): `invite-officer`, `accept-invite` and
 * `invites`, with upstream's arguments, refusals and answers (`vote-cli/src/verbs/officer/
 * invite-officer.ts`, `accept-invite.ts`, `invites.ts`, and the shared `invite-send.ts` and
 * `invite-share.ts`).
 *
 * `invite-officer` mints a one-time invitation key, writes the invitation signed with the
 * officer's key, which the approval token unseals, and puts the key's secret half in a share file:
 * a create-once 0600 file in a private `secrets` directory, checked before anything is written.
 * `accept-invite` reads a share file and answers the invitation it names with the invitation key,
 * as upstream does, so it takes no token. `invites` lists the officer invitations whose pairing
 * still stands (`src/governance/invite.ts`).
 *
 * @module
 */

import { bytesToHex, generateSigningKey, hexToBytes, sign } from '@cosys/crypto';
import { type Rec } from '@cosys/meta';

import { AUTHORITY, key } from '../concepts';
import type { Answer } from '../ctl/protocol';
import type { Peer } from '../daemon/peer';
import { currentAdmin, officersOf } from '../governance/admin';
import {
  AUTHORITY_INVITE,
  OFFICER_INVITE,
  answerRecord,
  authorityInvitationRecord,
  authorityInvites,
  chainsOf,
  invitationRecord,
  inviteKeyPair,
  liveInvitations,
  resendRecord,
  standingAt,
  withdrawalRecord,
} from '../governance/invite';
import { sha256 } from '../records';
import { Signer } from '../signing';
import { validate } from '../validation';
import {
  APPROVAL_ARGS,
  PERSON_TEXT,
  approvalOf,
  officerKey,
  parseScopes,
  write,
} from './admin-change';
import { assertTestParty, directoryOf, held, openNetwork, pickArgs } from './officer';
import { Refusal, verbRefusal } from './refusals';
import { assertSecretTarget, readSecretSource, writeSecretFile } from './secrets';

type Body = Readonly<Record<string, unknown>>;
const bodyOf = (r: Rec): Body => r.body as Body;

const INVITE_ARGS = ['network', 'name', 'title', 'scopes', 'shareFile', ...APPROVAL_ARGS];
const AUTHORITY_INVITE_ARGS = ['network', 'name', 'shareFile', ...APPROVAL_ARGS];
/** Upstream's `SLOT_CID_RE`. */
const SLOT = /^[A-Za-z0-9]{8,128}$/;

/**
 * What this peer reads of the invitations: the shared records and the officer's own drafts, the
 * resends and withdrawals upstream writes unsigned (deviation X9).
 */
async function withDrafts(peer: Peer, records: readonly Rec[]): Promise<Rec[]> {
  return [...records, ...(await peer.drafts.log())];
}
const ACCEPT_ARGS = ['network', 'kind', 'shareFile', 'decline', 'lookupTimeoutMs'];
const LOOKUP_TIMEOUT = /^\d{1,6}$/;
const HEX64 = /^[0-9a-f]{64}$/i;

/** Upstream's designator-less UTC time, as Temporal prints one: no trailing zeros in the fraction. */
export function plainUtc(ms: number): string {
  const [whole, fraction = ''] = new Date(ms).toISOString().slice(0, -1).split('.');
  const kept = fraction.replace(/0+$/, '');
  return kept === '' ? whole! : `${whole}.${kept}`;
}

/**
 * The share text, in upstream's fields and order. Its signature binds what the invitation offers to
 * its key, over the bytes upstream signs. Upstream's invitation key is secp256k1; vt's is Ed25519,
 * as every vt key is (plan 1.5), so a share opens only on the implementation that made it.
 */
function shareText(invitation: Rec, secret: Uint8Array): string {
  const b = bodyOf(invitation);
  const expiration = plainUtc(b.expiration as number);
  if (b.type === AUTHORITY_INVITE) {
    const digest = hexToBytes(sha256([b.type, b.name, expiration].join('|')));
    return JSON.stringify({
      invitePrivate: bytesToHex(secret),
      inviteKey: b.inviteKey,
      inviteSignature: bytesToHex(sign(digest, secret)),
      expiration,
      type: b.type,
      name: b.name,
    });
  }
  const offered = [b.name, b.title, JSON.stringify(b.scopes), b.type, expiration, b.inviteKey];
  const digest = hexToBytes(sha256(offered.join('|')));
  return JSON.stringify({
    invitePrivate: bytesToHex(secret),
    inviteKey: b.inviteKey,
    inviteSignature: bytesToHex(sign(digest, secret)),
    expiration,
    type: b.type,
    name: b.name,
    title: b.title,
  });
}

/** Upstream's engine error when the inviter is not an officer of the current administration. */
const adminNotFound = (): Refusal =>
  new Refusal('Error', 'unknown', 'Unknown error: Error: Admin not found', ['Error']);

async function inviteOfficer(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  pickArgs(args, INVITE_ARGS);
  assertTestParty(peer);
  const { name, title } = args;
  if (typeof name !== 'string' || !PERSON_TEXT.test(name)) throw verbRefusal('name-required');
  if (typeof title !== 'string' || !PERSON_TEXT.test(title)) throw verbRefusal('title-required');
  const scopes = parseScopes(args['scopes']);
  if (typeof args['shareFile'] !== 'string') throw verbRefusal('share-file-required');
  const shareFile = assertSecretTarget(args['shareFile']);
  const token = approvalOf(args);

  const { log, net, me } = await openNetwork(peer, args['network']);
  const secret = officerKey(peer, token);
  const inviteSecret = generateSigningKey();
  try {
    const now = Date.now();
    const authority = log.records().find((r) => r.concept === key(AUTHORITY));
    const current = currentAdmin(log.records(), String(bodyOf(net).authority), now);
    if (
      !authority ||
      !current ||
      !officersOf(log.records(), current).some((o) => bodyOf(o).user === me)
    )
      throw adminNotFound();
    const invitation = invitationRecord({
      authority,
      name,
      title,
      scopes,
      inviteKey: inviteKeyPair(inviteSecret).inviteKey,
      by: me,
      at: now,
    });
    await write(peer, [invitation], new Signer(me, 'person', secret));
    writeSecretFile(shareFile, shareText(invitation, inviteSecret));
    return { shareFile, scopes, signatures: 1, ms: Math.round(performance.now() - began) };
  } finally {
    secret.fill(0);
    inviteSecret.fill(0);
  }
}

/** Upstream's `InviteShareError`: fixed messages, never any share content. */
const SHARE_MESSAGES: Readonly<Record<string, string>> = {
  malformed: 'Invitation text is malformed',
  'wrong-type': 'Invitation is for a different role',
  'not-found': 'Invitation not found on this device',
  'already-answered': 'Invitation has already been answered',
  'no-longer-valid': 'Invitation was withdrawn or has expired',
};
const shareError = (code: string): Refusal =>
  new Refusal('InviteShareError', code, SHARE_MESSAGES[code]!);

interface Share {
  readonly secret: Uint8Array;
  readonly inviteKey: string;
  readonly type?: string;
}

/**
 * Upstream's `parseInviteShare`: a bare 64-hex secret, or the share's JSON, whose key, when it
 * names one, must be the secret's.
 */
function parseShare(text: string): Share | undefined {
  const fromSecret = (hex: string): Share | undefined => {
    if (!HEX64.test(hex)) return undefined;
    const secret = hexToBytes(hex.toLowerCase());
    return { secret, inviteKey: inviteKeyPair(secret).inviteKey };
  };
  if (text === '') return undefined;
  if (HEX64.test(text)) return fromSecret(text);
  let o: unknown;
  try {
    o = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof o !== 'object' || o === null) return undefined;
  const rec = o as Record<string, unknown>;
  if (typeof rec['invitePrivate'] !== 'string') return undefined;
  const share = fromSecret(rec['invitePrivate']);
  if (!share) return undefined;
  const named = rec['inviteKey'];
  if (named !== undefined && (typeof named !== 'string' || named.toLowerCase() !== share.inviteKey))
    return undefined;
  const type = rec['type'];
  return typeof type === 'string' && ['au', 'of', 'k', 'r'].includes(type)
    ? { ...share, type }
    : share;
}

/**
 * Upstream's `resolveInviteFromShare`: the invitation a share names, by its key and type, once its
 * pairing still stands; otherwise the share error that says why.
 */
function resolveShare(
  records: readonly Rec[],
  authority: string,
  text: string,
  type: string,
  shared_: ReadonlySet<string>,
): {
  readonly head: Rec;
  readonly share: Share;
} {
  const share = parseShare(text);
  if (!share) throw shareError('malformed');
  if (share.type !== undefined && share.type !== type) {
    share.secret.fill(0);
    throw shareError('wrong-type');
  }
  const chains = chainsOf(records, authority).filter(
    (c) => c.inviteKey === share.inviteKey && bodyOf(c.versions[0]!).type === type,
  );
  const standing = chains.length === 1 ? standingAt(records, chains[0]!, Date.now()) : undefined;
  const fail = (code: string): never => {
    share.secret.fill(0);
    throw shareError(code);
  };
  switch (standing?.status) {
    case 'live': {
      // A resend still a draft is answered on the newest version the network holds.
      const shared = chains[0]!.versions.filter((v) => shared_.has(v.id));
      return { head: shared[shared.length - 1] ?? standing.head!, share };
    }
    case 'answered':
      return fail('already-answered');
    case 'no-longer-valid':
      return fail('no-longer-valid');
    default:
      return fail('not-found');
  }
}

async function acceptInvite(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  pickArgs(args, ACCEPT_ARGS);
  assertTestParty(peer);
  const kind = args['kind'];
  if (kind !== 'officer' && kind !== 'authority') throw verbRefusal('kind-invalid');
  if (args['decline'] !== undefined && args['decline'] !== true) throw verbRefusal('bad-arg');
  const decline = args['decline'] === true;
  const timeout = args['lookupTimeoutMs'];
  if (timeout !== undefined && (typeof timeout !== 'string' || !LOOKUP_TIMEOUT.test(timeout)))
    throw verbRefusal('bad-arg');
  const file = args['shareFile'];
  if (typeof file !== 'string') throw verbRefusal('secret-path-relative');
  const text = readSecretSource(file);

  const { log, net, me } = await openNetwork(peer, args['network']);
  const authority = String(bodyOf(net).authority);
  const type = kind === 'officer' ? OFFICER_INVITE : AUTHORITY_INVITE;
  const records = await withDrafts(peer, log.records());
  const shared = new Set(log.records().map((r) => r.id));
  const { head, share } = resolveShare(records, authority, text, type, shared);
  try {
    const user = decline || kind === 'authority' ? undefined : me;
    const answer = inviteKeyPair(share.secret).signer.sign(
      answerRecord(head, user, Date.now(), !decline),
    );
    const all = await held(peer);
    const v = validate(answer, all, {
      concepts: peer.concepts,
      directory: directoryOf(all),
      adminDelayMs: 0,
    });
    if (v !== 'valid') throw new Error(`${answer.concept}: ${JSON.stringify(v)}`);
    await peer.storage.append(answer);
  } finally {
    share.secret.fill(0);
  }
  return { kind, accepted: !decline, ms: Math.round(performance.now() - began) };
}

async function invites(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  pickArgs(args, ['network']);
  assertTestParty(peer);
  const { log, net } = await openNetwork(peer, args['network']);
  const records = await withDrafts(peer, log.records());
  const authority = String(bodyOf(net).authority);
  const now = Date.now();
  // Upstream lists them in content id order, and names no title for an officer invitation.
  const officer = liveInvitations(records, authority, now)
    .sort((a, b) => (a.id < b.id ? -1 : 1))
    .map((r) => ({ slot: r.id, name: bodyOf(r).name, title: '', answered: false }));
  const others = authorityInvites(records, authority, now).map((i) => ({
    name: i.name,
    answered: i.answered,
    accepted: i.accepted,
  }));
  return { officer, authority: others, ms: Math.round(performance.now() - began) };
}

/** Upstream's `invite-authority`: an invitation to another authority, signed by an `iad` officer. */
async function inviteAuthority(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  pickArgs(args, AUTHORITY_INVITE_ARGS);
  assertTestParty(peer);
  const { name } = args;
  if (typeof name !== 'string' || !PERSON_TEXT.test(name)) throw verbRefusal('name-required');
  if (typeof args['shareFile'] !== 'string') throw verbRefusal('share-file-required');
  const shareFile = assertSecretTarget(args['shareFile']);
  const token = approvalOf(args);
  const { log, me } = await openNetwork(peer, args['network']);
  const secret = officerKey(peer, token);
  const inviteSecret = generateSigningKey();
  try {
    const authority = log.records().find((r) => r.concept === key(AUTHORITY));
    if (!authority) throw adminNotFound();
    const invitation = authorityInvitationRecord({
      authority,
      name,
      inviteKey: inviteKeyPair(inviteSecret).inviteKey,
      by: me,
      at: Date.now(),
    });
    await write(peer, [invitation], new Signer(me, 'person', secret));
    writeSecretFile(shareFile, shareText(invitation, inviteSecret));
    return { shareFile, signatures: 1, ms: Math.round(performance.now() - began) };
  } finally {
    secret.fill(0);
    inviteSecret.fill(0);
  }
}

/**
 * Upstream's `liveSlot`: the slot must be one of the authority's live officer invitations, as this
 * peer reads them. Neither verb takes a token, so a token argument is `bad-arg`.
 */
async function liveSlot(
  peer: Peer,
  args: Answer,
): Promise<{ head: Rec; me: string; records: Rec[] }> {
  pickArgs(args, ['network', 'slot']);
  assertTestParty(peer);
  const slot = args['slot'];
  if (typeof slot !== 'string' || !SLOT.test(slot)) throw verbRefusal('slot-required');
  const { log, net, me } = await openNetwork(peer, args['network']);
  const records = await withDrafts(peer, log.records());
  const head = liveInvitations(records, String(bodyOf(net).authority), Date.now()).find(
    (r) => r.id === slot,
  );
  if (!head) throw verbRefusal('slot-unknown');
  return { head, me, records };
}

/**
 * Upstream's `resend-invite`: the invitation again, a new version that supersedes the head, kept as
 * the officer's draft (X9) since upstream writes it unsigned.
 */
async function resendInvite(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const { head, me } = await liveSlot(peer, args);
  const next = resendRecord(head, me, Math.max(Date.now(), head.stamp + 1));
  await peer.drafts.append(next);
  return { slot: next.id, previous: head.id, ms: Math.round(performance.now() - began) };
}

/** Upstream's `cancel-invite`: the invitation withdrawn, as the officer's draft (X9). */
async function cancelInvite(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const { head, me } = await liveSlot(peer, args);
  await peer.drafts.append(withdrawalRecord(head, me, Math.max(Date.now(), head.stamp)));
  return { slot: head.id, cancelled: true, ms: Math.round(performance.now() - began) };
}

export const INVITE_VERBS = {
  'invite-officer': inviteOfficer,
  'invite-authority': inviteAuthority,
  'resend-invite': resendInvite,
  'cancel-invite': cancelInvite,
  'accept-invite': acceptInvite,
  invites,
};
