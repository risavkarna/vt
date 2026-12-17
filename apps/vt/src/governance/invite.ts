/**
 * Officer invitations (plan 2.1, third slice): how an authority pairs with a person it has not met
 * yet, so that what the person sends it is admitted (law D1). They follow upstream's engine
 * (`AuthorityEngine.createOfficerInvite`, `saveInviteWithSigning`, `resendInvite`, `cancelInvite`,
 * `InvitationEngine.respondToInvite`, `readInviteChain`), in the shapes the conversion gives upstream's rows.
 *
 * An officer of the current administration mints a one-time invitation key and writes an
 * invitation for it: the name and title it offers, the scopes, and an expiry an hour on. The key's
 * secret half goes to the invitee alone, in a share file. A resend is a new version of the same
 * invitation that supersedes the last, with the same key and expiry; a cancellation names the
 * version it withdraws. The invitee answers with the invitation key: the answer's author is the
 * key's holder, so only the person who holds the share can answer, and an acceptance names the
 * user who takes the place offered.
 *
 * Whether a pairing stands is a read over the invitation's versions, as upstream's
 * `readInviteChain` reads one, at a time: the latest version made by then is its head, and the
 * pairing stands while no answer counts yet, the head is not withdrawn, no earlier version was
 * withdrawn after the head was made, and the expiry is ahead. The first answer made while it
 * stood is the one that counts (D1); records do not say which, so the order a replica receives
 * them in never changes it (C5).
 *
 * @module
 */

import { bytesToHex, generateSigningKey, signingPublicKey } from '@cosys/crypto';
import { targets, type Rec } from '@cosys/meta';

import {
  AUTHORITY,
  INVITATION,
  INVITATION_ANSWER,
  INVITATION_CANCELLATION,
  USER,
  key,
} from '../concepts';
import { record } from '../records';
import { Signer } from '../signing';
import { toSecond } from './admin';

/** How long an invitation stays open: upstream's `invitationSpanMinutes`, an hour. */
export const INVITATION_SPAN_MS = 60 * 60 * 1000;
/** Upstream's invite type for an officer invitation. */
export const OFFICER_INVITE = 'of';
/** Upstream's invite type for an authority invitation. */
export const AUTHORITY_INVITE = 'au';

type Body = Readonly<Record<string, unknown>>;
const bodyOf = (r: Rec): Body => r.body as Body;
const ofConcept = (records: readonly Rec[], concept: Parameters<typeof key>[0]): Rec[] =>
  records.filter((r) => r.concept === key(concept));
/** Record order: by stamp, then id, so every replica orders the same records the same way. */
const earlier = (a: Rec, b: Rec): number =>
  a.stamp - b.stamp || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** The author of an answer: whoever holds an invitation key's secret half. */
export const inviteeOf = (inviteKey: string): string => `invite-key/${inviteKey}`;

/** A one-time invitation key: its secret half signs the answer, its public half is in the invitation. */
export function inviteKeyPair(secret: Uint8Array = generateSigningKey()): {
  readonly inviteKey: string;
  readonly signer: Signer;
} {
  const inviteKey = bytesToHex(signingPublicKey(secret));
  return { inviteKey, signer: new Signer(inviteeOf(inviteKey), 'person', secret) };
}

export interface InvitationInit {
  readonly authority: Rec;
  readonly name: string;
  readonly title: string;
  readonly scopes: readonly string[];
  /** The invitation key's public half, hex. */
  readonly inviteKey: string;
  readonly by: string;
  readonly at: number;
}

/** An officer invitation, as `invite-officer` writes it. */
export function invitationRecord(i: InvitationInit): Rec {
  const authority = String(bodyOf(i.authority).id);
  return record({
    concept: key(INVITATION),
    author: i.by,
    stamp: i.at,
    entity: `authority/${authority}/invitation/${i.inviteKey}`,
    refs: [{ role: 'of', target: i.authority.id }],
    body: {
      authority,
      type: OFFICER_INVITE,
      name: i.name,
      title: i.title,
      scopes: i.scopes,
      expiration: i.at + INVITATION_SPAN_MS,
      inviteKey: i.inviteKey,
    },
  });
}

/** An invitation to another authority, as `invite-authority` writes it: a name, no title or scopes. */
export function authorityInvitationRecord(i: Omit<InvitationInit, 'title' | 'scopes'>): Rec {
  const authority = String(bodyOf(i.authority).id);
  return record({
    concept: key(INVITATION),
    author: i.by,
    stamp: i.at,
    entity: `authority/${authority}/invitation/${i.inviteKey}`,
    refs: [{ role: 'of', target: i.authority.id }],
    body: {
      authority,
      type: AUTHORITY_INVITE,
      name: i.name,
      expiration: i.at + INVITATION_SPAN_MS,
      inviteKey: i.inviteKey,
    },
  });
}

/** A resend: the same invitation again, superseding its head. It does not extend the expiry. */
export function resendRecord(head: Rec, by: string, at: number): Rec {
  return record({
    concept: key(INVITATION),
    author: by,
    stamp: at,
    entity: head.entity,
    refs: [
      { role: 'of', target: targets(head, 'of')[0]! },
      { role: 'supersedes', target: head.id },
    ],
    body: head.body,
  });
}

/**
 * The invitee's answer, by the invitation key: an officer's acceptance names the user who takes the
 * place; an authority's names no one, as upstream's answer carries no invoked id.
 */
export function answerRecord(
  head: Rec,
  user: string | undefined,
  at: number,
  accepted = user !== undefined,
): Rec {
  const b = bodyOf(head);
  return record({
    concept: key(INVITATION_ANSWER),
    author: inviteeOf(String(b.inviteKey)),
    stamp: at,
    entity: `${head.entity}/answer`,
    refs: [{ role: 'answers', target: head.id }],
    body:
      user === undefined
        ? { authority: b.authority, accepted }
        : { authority: b.authority, accepted: true, user },
  });
}

/** An invitation withdrawn: the version it names, and so the invitation, while that is the head. */
export function withdrawalRecord(head: Rec, by: string, at: number): Rec {
  return record({
    concept: key(INVITATION_CANCELLATION),
    author: by,
    stamp: at,
    entity: `${head.entity}/cancellation`,
    refs: [{ role: 'cancels', target: head.id }],
    body: { authority: bodyOf(head).authority },
  });
}

/** One invitation: its versions in the order they were made, the first being the original. */
export interface Chain {
  readonly versions: readonly Rec[];
  /** The authority it pairs with. */
  readonly authority: string;
  readonly inviteKey: string;
}

/** The invitations of an authority, or of every authority, each with its versions. */
export function chainsOf(records: readonly Rec[], authority?: string): Chain[] {
  const byEntity = new Map<string, Rec[]>();
  for (const r of ofConcept(records, INVITATION)) {
    if (authority !== undefined && bodyOf(r).authority !== authority) continue;
    const list = byEntity.get(r.entity) ?? [];
    list.push(r);
    byEntity.set(r.entity, list);
  }
  return [...byEntity.values()].map((versions) => {
    const sorted = [...versions].sort(earlier);
    const b = bodyOf(sorted[0]!);
    return { versions: sorted, authority: String(b.authority), inviteKey: String(b.inviteKey) };
  });
}

/** The chain one version belongs to. */
export function chainOf(records: readonly Rec[], version: Rec): Chain | undefined {
  return chainsOf(records, String(bodyOf(version).authority)).find((c) =>
    c.versions.some((v) => v.id === version.id),
  );
}

/** Upstream's `InviteSlotResolution` statuses. */
export type InviteStatus = 'live' | 'answered' | 'no-longer-valid' | 'not-found' | 'ambiguous';

export interface Standing {
  readonly status: InviteStatus;
  /** The latest version made by then, if any. */
  readonly head?: Rec;
  /** The answer that counts, once one does. */
  readonly answer?: Rec;
}

const versionIds = (c: Chain): Set<string> => new Set(c.versions.map((v) => v.id));

/**
 * Whether the pairing stands at `at`, by the versions and withdrawals made by then and the answers
 * made before it: upstream's `readInviteChain`, with record stamps for its resend times. Two
 * originals of one invitation key are `ambiguous`, as two signing nonces are upstream.
 */
export function standingAt(records: readonly Rec[], chain: Chain, at: number): Standing {
  const versions = chain.versions.filter((v) => v.stamp <= at);
  const head = versions[versions.length - 1];
  if (head === undefined) return { status: 'not-found' };
  if (versions.filter((v) => targets(v, 'supersedes').length === 0).length > 1)
    return { status: 'ambiguous', head };
  const answer = countedAnswer(records, chain, at);
  if (answer) return { status: 'answered', head, answer };
  return { status: closed(records, chain, head, at) ? 'no-longer-valid' : 'live', head };
}

/**
 * Withdrawn or expired at `at`: the head withdrawn, or an earlier version withdrawn after the head
 * was made (upstream's backstop), or the expiry reached, compared as upstream compares a canonical
 * second with the fractional expiry.
 */
function closed(records: readonly Rec[], chain: Chain, head: Rec, at: number): boolean {
  const ids = versionIds(chain);
  const withdrawn = ofConcept(records, INVITATION_CANCELLATION).some((c) => {
    if (c.stamp > at) return false;
    const t = targets(c, 'cancels')[0];
    if (t === undefined || !ids.has(t)) return false;
    return t === head.id || c.stamp > head.stamp;
  });
  return withdrawn || toSecond(at) >= (bodyOf(head).expiration as number);
}

/**
 * The answer that counts by `at`: the first, in record order, made while the pairing stood. Each
 * later answer finds it answered, so at most one counts (D1).
 */
export function countedAnswer(records: readonly Rec[], chain: Chain, at: number): Rec | undefined {
  const ids = versionIds(chain);
  const answers = ofConcept(records, INVITATION_ANSWER)
    .filter((a) => a.stamp <= at && targets(a, 'answers').some((t) => ids.has(t)))
    .sort(earlier);
  for (const a of answers) {
    const versions = chain.versions.filter((v) => v.stamp <= a.stamp);
    const head = versions[versions.length - 1];
    if (head && !closed(records, chain, head, a.stamp)) return a;
  }
  return undefined;
}

/** An officer invitation the `invites` verb lists: its head, while the pairing stands. */
export function liveInvitations(records: readonly Rec[], authority: string, now: number): Rec[] {
  return chainsOf(records, authority)
    .filter((c) => bodyOf(c.versions[0]!).type === OFFICER_INVITE)
    .map((c) => standingAt(records, c, now))
    .filter((s) => s.status === 'live')
    .map((s) => s.head!);
}

/** An authority invitation as `invites` lists it: every one made, with its answer if any. */
export interface AuthorityInvite {
  readonly name: string;
  readonly answered: boolean;
  readonly accepted: boolean | null;
  readonly original: Rec;
}

/** Upstream's `getAuthorityInvites`: each authority invitation, answered or not, in record order. */
export function authorityInvites(
  records: readonly Rec[],
  authority: string,
  now: number,
): AuthorityInvite[] {
  return chainsOf(records, authority)
    .filter((c) => bodyOf(c.versions[0]!).type === AUTHORITY_INVITE)
    .map((c) => {
      const a = countedAnswer(records, c, now);
      return {
        name: String(bodyOf(c.versions[0]!).name),
        answered: a !== undefined,
        accepted: a === undefined ? null : bodyOf(a).accepted === true,
        original: c.versions[0]!,
      };
    })
    .sort((x, y) => earlier(x.original, y.original));
}

export interface Invitee {
  readonly user: string;
  readonly name: string;
  /** The version the counted acceptance answered. */
  readonly slot: string;
}

/**
 * The people who accepted an officer invitation of this authority and whose user record is held:
 * upstream's `getAcceptedOfficerInvitees`, sorted by name then slot, each user once. The name is
 * the one the invitation offered, or the user's own when that is blank.
 */
export function acceptedInvitees(
  records: readonly Rec[],
  authority: string,
  now: number,
): Invitee[] {
  const names = new Map(
    ofConcept(records, USER).map((u) => [String(bodyOf(u).id), String(bodyOf(u).name)]),
  );
  const found: Invitee[] = [];
  for (const c of chainsOf(records, authority)) {
    if (bodyOf(c.versions[0]!).type !== OFFICER_INVITE) continue;
    const a = countedAnswer(records, c, now);
    if (!a || bodyOf(a).accepted !== true) continue;
    const user = String(bodyOf(a).user);
    const own = names.get(user);
    if (own === undefined) continue;
    const slot = targets(a, 'answers')[0]!;
    const offered = String(bodyOf(c.versions[0]!).name);
    found.push({ user, name: offered.trim() !== '' ? offered : own, slot });
  }
  found.sort(
    (a, b) => a.name.localeCompare(b.name) || (a.slot < b.slot ? -1 : a.slot > b.slot ? 1 : 0),
  );
  const seen = new Set<string>();
  return found.filter((i) => !seen.has(i.user) && Boolean(seen.add(i.user)));
}

/** The authority record an invitation is of. */
export const authorityOf = (records: readonly Rec[], invitation: Rec): Rec | undefined =>
  ofConcept(records, AUTHORITY).find((a) => a.id === targets(invitation, 'of')[0]);
