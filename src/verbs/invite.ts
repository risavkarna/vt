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
  OFFICER_INVITE,
  answerRecord,
  chainsOf,
  invitationRecord,
  inviteKeyPair,
  liveInvitations,
  standingAt,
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
    case 'live':
      return { head: standing.head!, share };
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
  // Only officer invitations are made yet, so an authority share is never found.
  const type = kind === 'officer' ? OFFICER_INVITE : 'au';
  const { head, share } = resolveShare(log.records(), authority, text, type);
  try {
    const answer = inviteKeyPair(share.secret).signer.sign(
      answerRecord(head, decline ? undefined : me, Date.now()),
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
  // Upstream lists them in content id order, and names no title for an officer invitation.
  const officer = liveInvitations(log.records(), String(bodyOf(net).authority), Date.now())
    .sort((a, b) => (a.id < b.id ? -1 : 1))
    .map((r) => ({ slot: r.id, name: bodyOf(r).name, title: '', answered: false }));
  return { officer, authority: [], ms: Math.round(performance.now() - began) };
}

export const INVITE_VERBS = {
  'invite-officer': inviteOfficer,
  'accept-invite': acceptInvite,
  invites,
};
