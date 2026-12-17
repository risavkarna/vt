/**
 * Administration changes (plan 2.1, second slice): the records of the `propose-admin` and
 * `cancel-admin-change` verbs, and the reads the `admin` verb and the validators share. They follow
 * upstream's engine (`AuthorityEngine.proposeAdmin`, `cancelAdminChange`, `getAdminDetails`), in
 * the shapes the conversion gives upstream's rows.
 *
 * A change is a proposal of the next administration: its whole roster, its thresholds and the time
 * it takes effect, which is the second `delay` after it is made (300 s unless a test run shortens
 * it, law D4). The proposer opens a signing session on it at the `rad` scope; that record's
 * signature is the proposer's, and each other officer who signs adds a cosign. Once the signers
 * hold the `rad` quorum of the administration current when the session opened (law D2), the next
 * administration is written: the generation, `enacts` the proposal and `answers` the session, and
 * an officer record for each roster entry. Signatures only add, so a sealed change stays sealed
 * (law E6, `docs/spec/lean/Quorum.lean`). A `rad` officer of the current administration may stop
 * a change before it takes effect with one signed cancellation.
 *
 * Times are compared to the second, as upstream compares canonical datetime strings.
 *
 * @module
 */

import { targets, type Rec } from '@cosys/meta';

import {
  ADMIN,
  ADMIN_CANCELLATION,
  ADMIN_PROPOSAL,
  COSIGN,
  OFFICER,
  SIGNING_SESSION,
  key,
} from '../concepts';
import { record } from '../records';
import { canonicalOf } from '../conversion/network';
import { ALL_SCOPES } from './found';

/** How long a change waits before it takes effect: upstream's `ADMIN_CHANGE_DELAY_MS`. */
export const ADMIN_CHANGE_DELAY_MS = 300_000;
/** The scope that governs administration changes. */
export const RAD = 'rad';

/** The start of the second a time falls in. */
export const toSecond = (ms: number): number => Math.floor(ms / 1000) * 1000;

/** When a change made at `now` takes effect: upstream's `adminChangeEffectiveAt`, to the second. */
export const effectiveAtOf = (now: number, delayMs: number = ADMIN_CHANGE_DELAY_MS): number =>
  toSecond(now + delayMs);

export interface Policy {
  readonly policy: string;
  readonly threshold: number;
}

/** One officer of a proposed administration; scopes sorted, as upstream's roster sorts them. */
export interface RosterEntry {
  readonly proposedName: string;
  readonly user: string;
  readonly title: string;
  readonly scopes: readonly string[];
}

type Body = Readonly<Record<string, unknown>>;
const bodyOf = (r: Rec): Body => r.body as Body;
const ofConcept = (records: readonly Rec[], concept: Parameters<typeof key>[0]): Rec[] =>
  records.filter((r) => r.concept === key(concept));
const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The policies' thresholds by scope, in the order they are listed. */
export const thresholdsOf = (policies: unknown): Record<string, number> =>
  Object.fromEntries(
    (Array.isArray(policies) ? (policies as Policy[]) : []).map((p) => [p.policy, p.threshold]),
  );

/** The signatures a scope needs in an administration: its policy, or one when none is set. */
export function thresholdOf(admin: Rec, scope: string): number {
  const p = (bodyOf(admin).thresholds as Policy[] | undefined)?.find((x) => x.policy === scope);
  return p?.threshold ?? 1;
}

/** The times of an authority's cancelled generations. */
export function cancelledOf(records: readonly Rec[], authority: string): Set<number> {
  return new Set(
    ofConcept(records, ADMIN_CANCELLATION)
      .filter((c) => bodyOf(c).authority === authority)
      .map((c) => toSecond(bodyOf(c).admin as number)),
  );
}

/**
 * The administration of an authority current at `at`: its latest generation in effect, not
 * cancelled, compared to the second as upstream compares times. Upstream keys a generation by its
 * second, so two never share one; if two do here, the later one made is current.
 */
export function currentAdmin(
  records: readonly Rec[],
  authority: string,
  at: number,
): Rec | undefined {
  const cancelled = cancelledOf(records, authority);
  const later = (a: Rec, b: Rec): boolean => {
    const ta = toSecond(bodyOf(a).effectiveAt as number);
    const tb = toSecond(bodyOf(b).effectiveAt as number);
    return ta !== tb ? ta > tb : a.stamp !== b.stamp ? a.stamp > b.stamp : a.id > b.id;
  };
  let current: Rec | undefined;
  for (const a of ofConcept(records, ADMIN)) {
    const t = bodyOf(a).effectiveAt;
    if (bodyOf(a).authority !== authority || typeof t !== 'number') continue;
    if (toSecond(t) > toSecond(at) || cancelled.has(toSecond(t))) continue;
    if (!current || later(a, current)) current = a;
  }
  return current;
}

/** The officer records of one generation, in user order. */
export function officersOf(records: readonly Rec[], admin: Rec): Rec[] {
  return ofConcept(records, OFFICER)
    .filter((o) => targets(o, 'of').includes(admin.id))
    .sort((a, b) => byText(String(bodyOf(a).user), String(bodyOf(b).user)));
}

/** The users of a generation who hold a scope. */
export function holdersOf(records: readonly Rec[], admin: Rec, scope: string): string[] {
  return officersOf(records, admin)
    .filter((o) => (bodyOf(o).scopes as string[]).includes(scope))
    .map((o) => String(bodyOf(o).user));
}

/** Who has signed a session: its opener, then each cosigner. */
export function signersOf(records: readonly Rec[], session: Rec): string[] {
  const cosigners = ofConcept(records, COSIGN)
    .filter((c) => targets(c, 'cosigns').includes(session.id))
    .map((c) => c.author);
  return [...new Set([session.author, ...cosigners])];
}

/** How many holders signed: the model's `count` (`Quorum.lean`), over distinct holders. */
export const quorumOf = (holders: readonly string[], signers: readonly string[]): number =>
  [...new Set(holders)].filter((h) => signers.includes(h)).length;

/** Whether enough holders signed (E6: more signers never unseal). */
export const sealed = (
  holders: readonly string[],
  need: number,
  signers: readonly string[],
): boolean => need <= quorumOf(holders, signers);

/** The change waiting to take effect at `now`: the latest proposal still ahead and not cancelled. */
export function pendingChange(
  records: readonly Rec[],
  authority: string,
  now: number,
): { readonly proposal: Rec; readonly promoted: boolean } | undefined {
  const cancelled = cancelledOf(records, authority);
  const proposal = ofConcept(records, ADMIN_PROPOSAL)
    .filter((p) => {
      const t = bodyOf(p).effectiveAt as number;
      return bodyOf(p).authority === authority && t > toSecond(now) && !cancelled.has(t);
    })
    .sort((a, b) => (bodyOf(b).effectiveAt as number) - (bodyOf(a).effectiveAt as number))[0];
  if (!proposal) return undefined;
  const at = bodyOf(proposal).effectiveAt;
  const promoted = ofConcept(records, ADMIN).some(
    (a) => bodyOf(a).authority === authority && bodyOf(a).effectiveAt === at,
  );
  return { proposal, promoted };
}

/** Upstream's roster order: by proposed name, then user. */
export const sortRoster = (entries: readonly RosterEntry[]): RosterEntry[] =>
  entries
    .map((e) => ({ ...e, scopes: [...e.scopes].sort() }))
    .sort((a, b) => byText(a.proposedName, b.proposedName) || byText(a.user, b.user));

/** Upstream's thresholds payload when a change sets them: every scope, a missing one at 1. */
export const policiesFrom = (thresholds: Readonly<Record<string, number>>): Policy[] =>
  ALL_SCOPES.map((policy) => ({ policy, threshold: thresholds[policy] ?? 1 }));

/** Upstream's `seedAdminThresholds`: each scope's current threshold, clamped to 1..max(1, officers). */
export function seedThresholds(policies: unknown, officers: number): Record<string, number> {
  const max = Math.max(1, officers);
  const now = thresholdsOf(policies);
  return Object.fromEntries(ALL_SCOPES.map((s) => [s, Math.min(max, Math.max(1, now[s] ?? 1))]));
}

export interface Change {
  readonly authority: Rec;
  /** The administration current when the change is made, whose `rad` holders seal it. */
  readonly current: Rec;
  readonly roster: readonly RosterEntry[];
  readonly thresholds: readonly Policy[];
  readonly effectiveAt: number;
  readonly by: string;
  readonly at: number;
}

const authorityIdOf = (c: { authority: Rec }): string => String(bodyOf(c.authority).id);

/** The proposal and its signing session; the session's own signature is the proposer's. */
export function proposeRecords(c: Change): { readonly proposal: Rec; readonly session: Rec } {
  const authority = authorityIdOf(c);
  const by = { author: c.by, stamp: c.at };
  const proposal = record({
    ...by,
    concept: key(ADMIN_PROPOSAL),
    entity: `authority/${authority}/admin-proposal/${canonicalOf(c.effectiveAt)}`,
    refs: [{ role: 'of', target: c.authority.id }],
    body: {
      authority,
      effectiveAt: c.effectiveAt,
      thresholds: c.thresholds,
      officers: sortRoster(c.roster),
    },
  });
  const session = record({
    ...by,
    concept: key(SIGNING_SESSION),
    entity: `${proposal.entity}/signing/${RAD}`,
    refs: [{ role: 'subject', target: proposal.id }],
    body: { authority, scope: RAD, admin: bodyOf(c.current).effectiveAt },
  });
  return { proposal, session };
}

/** One more officer's signature on a session. */
export function cosignRecord(session: Rec, by: string, at: number): Rec {
  return record({
    concept: key(COSIGN),
    author: by,
    stamp: at,
    entity: `${session.entity}/cosign/${by}`,
    refs: [{ role: 'cosigns', target: session.id }],
    body: {},
  });
}

/** The next administration a sealed change writes: the generation, then its officers. */
export function promotionRecords(
  authority: Rec,
  proposal: Rec,
  session: Rec,
  by: string,
  at: number,
): Rec[] {
  const p = bodyOf(proposal);
  const id = String(p.authority);
  const effectiveAt = p.effectiveAt as number;
  const admin = record({
    author: by,
    stamp: at,
    concept: key(ADMIN),
    entity: `authority/${id}/admin/${canonicalOf(effectiveAt)}`,
    refs: [
      { role: 'of', target: authority.id },
      { role: 'enacts', target: proposal.id },
      { role: 'answers', target: session.id },
    ],
    body: { authority: id, effectiveAt, thresholds: p.thresholds },
  });
  const officers = [...(p.officers as RosterEntry[])]
    .sort((a, b) => byText(a.user, b.user))
    .map((o) =>
      record({
        author: by,
        stamp: at,
        concept: key(OFFICER),
        entity: `${admin.entity}/officer/${o.user}`,
        refs: [{ role: 'of', target: admin.id }],
        body: { authority: id, admin: effectiveAt, user: o.user, title: o.title, scopes: o.scopes },
      }),
    );
  return [admin, ...officers];
}

/** A `rad` officer stops the change taking effect at `effectiveAt`: the generation, or the proposal. */
export function cancellationRecord(target: Rec, by: string, at: number): Rec {
  const t = bodyOf(target);
  const effectiveAt = t.effectiveAt as number;
  return record({
    concept: key(ADMIN_CANCELLATION),
    author: by,
    stamp: at,
    entity: `authority/${String(t.authority)}/admin/${canonicalOf(effectiveAt)}/cancellation`,
    refs: [{ role: 'cancels', target: target.id }],
    body: { authority: t.authority, admin: effectiveAt, user: by },
  });
}
