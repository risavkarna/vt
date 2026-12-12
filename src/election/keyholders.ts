/**
 * Keyholder seat invitations (plan track 4), as upstream's `inviteKeyholderSeat` makes them
 * (`workflows` `keyholder-seat-invite.ts`, `keyholder-invite-expiry.ts`, `invite-share.ts`, read at
 * a8b3835): an INVITATION of type `k`, of an election proposal, naming the seat, its expiry and the
 * public half of a fresh invitation key. The private half goes only into the share the officer hands
 * the keyholder, never into a record.
 *
 * @module
 */

import { bytesToHex } from '@cosys/crypto';
import type { Rec } from '@cosys/meta';

import { INVITATION, key } from '../concepts';
import { inviteKeyPair } from '../governance/invite';
import { record } from '../records';
import type { ElectionProposalBody } from './setup';

/** Upstream's invite type for a keyholder seat. */
export const KEYHOLDER_INVITE = 'k';
/** The validities an officer may choose, in hours (upstream's `KEYHOLDER_INVITE_EXPIRY_HOURS`). */
export const KEYHOLDER_EXPIRY_HOURS: readonly number[] = [1, 12, 24, 72, 168];
export const DEFAULT_KEYHOLDER_EXPIRY_HOURS = 24;
const HOUR_MS = 3_600_000;

export interface KeyholderInvitationBody {
  readonly authority: string;
  readonly type: typeof KEYHOLDER_INVITE;
  readonly election: string;
  readonly name: string;
  /** Epoch ms. */
  readonly expiration: number;
  readonly inviteKey: string;
}

/** A keyholder invitation's entity: under its election, by its key. */
export const seatEntity = (election: Rec, inviteKey: string): string =>
  `${election.entity}/invitation/${inviteKey}`;

/** True when `hours` is an offered validity and the expiry is exactly that long after `at`. */
export const presetExpiry = (at: number, expiration: number): boolean =>
  KEYHOLDER_EXPIRY_HOURS.some((h) => expiration === at + h * HOUR_MS);

/** A new seat: the unsigned invitation and the share's text (upstream's `serializeInviteShare`). */
export function keyholderInvitation(
  by: string,
  election: Rec<ElectionProposalBody>,
  name: string,
  expiryHours: number,
  at: number,
): { invitation: Rec<KeyholderInvitationBody>; share: string } {
  const secret = crypto.getRandomValues(new Uint8Array(32));
  const { inviteKey } = inviteKeyPair(secret);
  const invitePrivate = bytesToHex(secret);
  secret.fill(0);
  const expiration = at + expiryHours * HOUR_MS;
  const body: KeyholderInvitationBody = {
    authority: election.body.authority,
    type: KEYHOLDER_INVITE,
    election: election.body.election,
    name,
    expiration,
    inviteKey,
  };
  const invitation = record({
    concept: key(INVITATION),
    author: by,
    stamp: at,
    entity: seatEntity(election, inviteKey),
    refs: [{ role: 'of', target: election.id }],
    body,
  }) as Rec<KeyholderInvitationBody>;
  // Every character outside printable ASCII as a \uXXXX escape, as upstream writes it.
  const share = JSON.stringify({
    invitePrivate,
    inviteKey,
    expiration: new Date(expiration).toISOString(),
    type: KEYHOLDER_INVITE,
    name,
  }).replace(/[^\x20-\x7e]/g, (ch) => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'));
  return { invitation, share };
}

/** The seats invited so far on an election: its keyholder invitations, each key once. */
export function invitedSeats(records: readonly Rec[], election: string): number {
  return new Set(
    records
      .filter(
        (r) =>
          r.concept === key(INVITATION) &&
          (r.body as KeyholderInvitationBody).type === KEYHOLDER_INVITE &&
          (r.body as KeyholderInvitationBody).election === election,
      )
      .map((r) => (r.body as KeyholderInvitationBody).inviteKey),
  ).size;
}
