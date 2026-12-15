/**
 * The officer's keyholder verbs (plan track 4): `invite-keyholder`, with upstream's arguments,
 * order of checks, refusals and answer (`vote-cli` `invite-keyholder.ts`, read at a8b3835).
 *
 * Every argument is checked before the token is read; then the network and the election open, the
 * key opens once for the preflight and once to sign, and the seat's invitation is written. The share
 * goes only to a new 0600 file in the peer's `secrets/`; the answer names the file, never the share.
 *
 * @module
 */

import { lstatSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

import type { Answer } from '../ctl/protocol';
import type { Peer, Registry } from '../daemon/peer';
import {
  DEFAULT_KEYHOLDER_EXPIRY_HOURS,
  KEYHOLDER_EXPIRY_HOURS,
  invitedSeats,
  keyholderInvitation,
} from '../election/keyholders';
import { managersOf } from '../election/setup';
import { Signer } from '../signing';
import { validate } from '../validation';
import { TokenRefused } from '../vault';
import { approvalFile, currentElection, party, pick, privateFileOnce } from './elections';
import { directoryOf, held, openOfficerNetwork } from './officer';
import { tokenRefused, verbRefusal } from './refusals';

const ALLOWED = [
  'network',
  'election',
  'name',
  'expiryHours',
  'shareName',
  'tokenFile',
  'approvalToken',
];
const NAME = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/;
const SHARE_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
const HOURS = /^\d{1,4}$/;

const exists = (path: string): boolean => {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
};

async function inviteKeyholder(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const a = pick(args, ALLOWED);
  party(peer);
  if (a.network === undefined) throw verbRefusal('network-required');
  if (a.election === undefined) throw verbRefusal('election-required');
  if (a.name === undefined) throw verbRefusal('name-required');
  const name = a.name;
  if (typeof name !== 'string' || !NAME.test(name)) throw verbRefusal('name-invalid');
  const hoursText =
    a.expiryHours === undefined ? String(DEFAULT_KEYHOLDER_EXPIRY_HOURS) : a.expiryHours;
  if (typeof hoursText !== 'string' || !HOURS.test(hoursText)) throw verbRefusal('expiry-invalid');
  const expiryHours = Number(hoursText);
  if (!KEYHOLDER_EXPIRY_HOURS.includes(expiryHours)) throw verbRefusal('expiry-not-preset');
  const shareName =
    a.shareName === undefined
      ? 'seat-' + name.toLowerCase().replace(/[^a-z0-9-]/g, '-')
      : a.shareName;
  if (typeof shareName !== 'string' || !SHARE_NAME.test(shareName))
    throw verbRefusal('share-name-invalid');
  const shareFile = join(peer.secretsDir, `${shareName}.share`);
  if (exists(shareFile)) throw verbRefusal('share-file-exists');
  const tokenFile = approvalFile(a);

  const { net, log, me } = await openOfficerNetwork(peer, { network: a.network });
  const authority = String((net.body as Readonly<Record<string, unknown>>).authority);
  const election = currentElection(log, authority, a.election, Date.now());
  if (peer.vault.publicKey() !== null) peer.authPrompts++;
  let secret: Uint8Array;
  try {
    ({ secret } = peer.vault.key(tokenFile));
  } catch (e) {
    if (e instanceof TokenRefused) throw tokenRefused(e.operation);
    throw e;
  }
  try {
    const now = Date.now();
    const managers = managersOf(log, authority, now);
    if (!managers || !managers.officers.includes(me)) throw verbRefusal('not-an-officer');
    const { invitation, share } = keyholderInvitation(me, election, name, expiryHours, now);
    const signed = new Signer(me, 'person', secret).sign(invitation);
    peer.authPrompts++;
    const all = await held(peer);
    if (validate(signed, all, { concepts: peer.concepts, directory: directoryOf(all) }) !== 'valid')
      throw verbRefusal('invitation-invalid');
    await peer.storage.append(signed);
    mkdirSync(peer.secretsDir, { recursive: true, mode: 0o700 });
    if (!privateFileOnce(shareFile, `${share}\n`)) throw verbRefusal('share-file-exists');
    const b = invitation.body;
    return {
      electionId: b.election,
      name,
      expiryHours,
      expiresAt: b.expiration,
      shareFile,
      inviteKey8: b.inviteKey.slice(-8),
      invitedSeats: invitedSeats((await held(peer)).records(), b.election),
      signatures: 1,
      ms: Math.round(performance.now() - began),
    };
  } finally {
    secret.fill(0);
  }
}

export const KEYHOLDER_VERBS: Registry = {
  'invite-keyholder': inviteKeyholder,
};
