/**
 * What an officer's ceremony verbs read of the held log, kept as the store adds records (2026-12-18,
 * the network bench). Each verb used to answer from passes over the whole log: the requests of an
 * authority, each request's latest decision, the live associations, the directory of keys. A join
 * calls those verbs a fixed number of times, so a join cost a fixed number of whole-log passes, and
 * grew with the network. The index takes each record once and answers the same questions; the
 * verbs ask it what they asked the log.
 *
 * Every answer is the one the log gives, whatever order the records came in: each "latest" or
 * "first" keeps the record the log's canonical order would, and a directory that a late record
 * would change is built again.
 *
 * @module
 */

import { canonical, targets, type Rec } from '@cosys/meta';

import {
  ASSOCIATION,
  ASSOCIATION_DECISION,
  ASSOCIATION_REQUEST,
  ATTESTATION_ANSWER,
  ATTESTATION_CHALLENGE,
  ELECTION_PROPOSAL,
  ELECTION_WITNESS,
  INVITATION,
  REGISTRATION_DECISION,
  RETRACTION,
  USER_KEY,
  key,
} from '../concepts';
import type { Peer } from '../daemon/peer';
import {
  isCeremonyRequest,
  type AssociationDecisionBody,
  type AssociationRequestBody,
  type CeremonyDecisionBody,
  type CeremonyRequestBody,
} from '../election/ceremony';
import { isReassociation, type ReassociationBody } from '../election/reassociation';
import type { ElectionProposalBody } from '../election/setup';
import { userIdOf } from '../governance/found';
import { inviteeOf } from '../governance/invite';
import { Directory } from '../signing';

type Body = Record<string, unknown>;
const bodyOf = (r: Rec): Body => (r.body ?? {}) as Body;

/** Oldest first: stamp, then id. */
const oldest = (a: Rec, b: Rec): number => a.stamp - b.stamp || (a.id < b.id ? -1 : 1);

/** The later of two decisions: the later stamp, then the greater id. */
const later = <R extends Rec>(a: R | undefined, b: R): R =>
  a === undefined || b.stamp > a.stamp || (b.stamp === a.stamp && b.id > a.id) ? b : a;

interface Held {
  readonly r: Rec;
  readonly key: string;
}

/** A list kept in arrival order and sorted oldest first when read, if anything came out of order. */
class Oldest<R extends Rec> {
  private list: R[] = [];
  private sorted = true;
  push(r: R): void {
    const last = this.list[this.list.length - 1];
    if (last !== undefined && oldest(last, r) > 0) this.sorted = false;
    this.list.push(r);
  }
  all(): readonly R[] {
    if (!this.sorted) {
      this.list.sort(oldest);
      this.sorted = true;
    }
    return this.list;
  }
}

export class CeremonyIndex {
  private readonly seen = new Set<string>();
  private readonly proposals = new Map<string, Rec<ElectionProposalBody>>();
  private readonly requests = new Oldest<Rec<CeremonyRequestBody>>();
  private readonly associationRequests = new Oldest<Rec<AssociationRequestBody>>();
  private readonly reassociations = new Oldest<Rec<ReassociationBody>>();
  /** Association and re-association requests by id. */
  private readonly requestById = new Map<string, Rec>();
  private readonly ceremonyById = new Map<string, Rec<CeremonyRequestBody>>();
  private readonly ceremonyOf = new Map<string, Oldest<Rec<CeremonyRequestBody>>>();
  /** Each registration request's latest decision. */
  readonly decided = new Map<string, Rec<CeremonyDecisionBody>>();
  /** Each association request's latest step. */
  readonly stepOf = new Map<string, Rec<AssociationDecisionBody>>();
  /** Each step's first challenge, in the log's order. */
  private readonly challengeOf = new Map<string, Rec>();
  private readonly answered = new Set<string>();
  /** Steps of status `c`: upstream's challenge count. */
  challenges = 0;
  private readonly associationIds = new Set<string>();
  private readonly gone = new Set<string>();
  /** Associations no later association supersedes and no retraction retracts. */
  associations = 0;
  /**
   * Association requests a sync may still take a step on: every request whose latest step is not
   * `a` or `r`, and some that are, dropped when read. A new step on a request puts it back.
   */
  private readonly open = new Set<string>();
  private readonly base = new Map<string, Held>();
  private readonly self = new Map<string, Held>();
  private baseDir: Directory | null = null;
  private syncDir: Directory | null = null;

  /** Takes records into the index; a record it holds is skipped. */
  add(records: Iterable<Rec>): this {
    for (const r of records) {
      if (this.seen.has(r.id)) continue;
      this.seen.add(r.id);
      this.take(r);
    }
    return this;
  }

  private take(r: Rec): void {
    const b = bodyOf(r);
    switch (r.concept) {
      case key(ELECTION_PROPOSAL):
        this.proposals.set(r.id, r as Rec<ElectionProposalBody>);
        return;
      case key(REGISTRATION_DECISION):
        for (const t of targets(r, 'decides'))
          this.decided.set(t, later(this.decided.get(t), r as Rec<CeremonyDecisionBody>));
        return;
      case key(ASSOCIATION_DECISION):
        if (b.status === 'c') this.challenges++;
        for (const t of targets(r, 'decides')) {
          this.stepOf.set(t, later(this.stepOf.get(t), r as Rec<AssociationDecisionBody>));
          if (this.requestById.has(t)) this.open.add(t);
        }
        return;
      case key(ATTESTATION_CHALLENGE): {
        const of = targets(r, 'of')[0];
        const had = of === undefined ? undefined : this.challengeOf.get(of);
        if (of !== undefined && (had === undefined || canonical(r, had) < 0))
          this.challengeOf.set(of, r);
        return;
      }
      case key(ATTESTATION_ANSWER): {
        const c = targets(r, 'answers')[0];
        if (c !== undefined) this.answered.add(c);
        return;
      }
      case key(ASSOCIATION):
        this.associationIds.add(r.id);
        if (!this.gone.has(r.id)) this.associations++;
        for (const t of targets(r, 'supersedes')) this.goes(t);
        return;
      case key(RETRACTION):
        for (const t of targets(r, 'retracts')) this.goes(t);
        return;
      case key(USER_KEY):
        this.addBase(String(b.user), String(b.key), r);
        return;
      case key(ELECTION_WITNESS):
        this.addBase(String(b.tsa), String(b.key), r);
        return;
      case key(INVITATION):
        this.addBase(inviteeOf(String(b.inviteKey)), String(b.inviteKey), r);
        return;
      case key(ASSOCIATION_REQUEST):
        this.requestById.set(r.id, r);
        this.open.add(r.id);
        if (isReassociation(r)) {
          this.reassociations.push(r);
          this.selfKeyed(r);
        } else this.associationRequests.push(r as Rec<AssociationRequestBody>);
        return;
      default:
        if (isCeremonyRequest(r)) {
          this.requests.push(r);
          this.ceremonyById.set(r.id, r);
          const of = this.ceremonyOf.get(r.body.registrant) ?? new Oldest();
          this.ceremonyOf.set(r.body.registrant, of);
          of.push(r);
          this.selfKeyed(r);
        }
    }
  }

  private goes(t: string): void {
    if (this.gone.has(t)) return;
    this.gone.add(t);
    if (this.associationIds.has(t)) this.associations--;
  }

  /** A voter is known by the key its registration or re-association request carries. */
  private selfKeyed(r: Rec): void {
    const k = bodyOf(r).key;
    if (typeof k !== 'string' || r.author !== userIdOf(k)) return;
    const had = this.self.get(r.author);
    if (had !== undefined && canonical(had.r, r) <= 0) return;
    this.self.set(r.author, { r, key: k });
    if (had !== undefined) {
      if (had.key !== k) this.syncDir = null;
    } else if (this.syncDir !== null && !this.base.has(r.author))
      this.syncDir.add(r.author, k, 'person');
  }

  /** A key the directory holds: the first in the log's order for each name. */
  private addBase(name: string, k: string, r: Rec): void {
    const had = this.base.get(name);
    if (had !== undefined && canonical(had.r, r) <= 0) return;
    this.base.set(name, { r, key: k });
    if (had !== undefined) {
      if (had.key !== k) {
        this.baseDir = null;
        this.syncDir = null;
      }
      return;
    }
    this.baseDir?.add(name, k, 'person');
    // A request's key the sync directory held under this name now gives way to this one.
    const selfKey = this.self.get(name)?.key;
    if (selfKey !== undefined && selfKey !== k) this.syncDir = null;
  }

  /** `directoryOf(log)`: who may sign on the peer's networks. A child: add to it freely. */
  directory(): Directory {
    return this.baseDirectory().child();
  }

  /** The directory with each voter's request key under the voter's id, as `peer-sync` reads it. */
  syncDirectory(): Directory {
    if (this.syncDir === null) {
      const dir = this.baseDirectory().child();
      for (const [name, h] of this.self) if (!this.base.has(name)) dir.add(name, h.key, 'person');
      this.syncDir = dir;
    }
    return this.syncDir.child();
  }

  private baseDirectory(): Directory {
    if (this.baseDir === null) {
      const dir = new Directory();
      for (const [name, h] of this.base) dir.add(name, h.key, 'person');
      this.baseDir = dir;
      this.syncDir = null;
    }
    return this.baseDir;
  }

  /** Whether a proposal of `authority` is among a record's `of` targets. */
  private ofAuthority(r: Rec, authority: string): boolean {
    return targets(r, 'of').some((t) => this.proposals.get(t)?.body.authority === authority);
  }

  /** `requestsOf`: the ceremony's registration requests to an authority's elections, oldest first. */
  requestsOf(authority: string): Rec<CeremonyRequestBody>[] {
    return this.requests.all().filter((r) => this.ofAuthority(r, authority));
  }

  /** The authority's request a registrant id names, the oldest if more than one does. */
  requestOf(authority: string, registrant: string): Rec<CeremonyRequestBody> | undefined {
    return this.ceremonyOf
      .get(registrant)
      ?.all()
      .find((r) => this.ofAuthority(r, authority));
  }

  /** The registration request an id names, if it is one of the authority's. */
  private isRequestOf(id: string, authority: string): Rec<CeremonyRequestBody> | undefined {
    const r = this.ceremonyById.get(id);
    return r !== undefined && this.ofAuthority(r, authority) ? r : undefined;
  }

  /** `associationRequestsOf`: the association requests of the authority's registrations. */
  associationRequestsOf(authority: string): Rec<AssociationRequestBody>[] {
    return this.associationRequests
      .all()
      .filter((q) => targets(q, 'of').some((t) => this.isRequestOf(t, authority) !== undefined));
  }

  /** `reassociationsOf`: an authority's re-association requests, oldest first. */
  reassociationsOf(authority: string): Rec<ReassociationBody>[] {
    return this.reassociations.all().filter((r) => r.body.authority === authority);
  }

  /**
   * The association requests a sync may take a step on, oldest first, each with the authority's
   * registration request it is of: those whose latest step is not `a` or `r`.
   */
  openAssociations(
    authority: string,
  ): { q: Rec<AssociationRequestBody>; req: Rec<CeremonyRequestBody> }[] {
    const out: { q: Rec<AssociationRequestBody>; req: Rec<CeremonyRequestBody> }[] = [];
    for (const id of this.open) {
      const status = this.stepOf.get(id)?.body.status;
      if (status === 'a' || status === 'r') {
        this.open.delete(id);
        continue;
      }
      const q = this.requestById.get(id);
      if (q === undefined || isReassociation(q)) continue;
      const req = this.isRequestOf(targets(q, 'of')[0] ?? '', authority);
      if (req !== undefined) out.push({ q: q as Rec<AssociationRequestBody>, req });
    }
    return out.sort((x, y) => oldest(x.q, y.q));
  }

  /** The authority's re-association requests whose latest step is not `a` or `r`, oldest first. */
  openReassociations(authority: string): Rec<ReassociationBody>[] {
    const out: Rec<ReassociationBody>[] = [];
    for (const id of this.open) {
      const status = this.stepOf.get(id)?.body.status;
      if (status === 'a' || status === 'r') {
        this.open.delete(id);
        continue;
      }
      const q = this.requestById.get(id);
      if (q !== undefined && isReassociation(q) && q.body.authority === authority) out.push(q);
    }
    return out.sort(oldest);
  }

  /** A request's status: `p` until an officer decides it, then the latest decision's outcome. */
  statusOf(req: Rec): 'p' | 'a' | 'r' {
    return this.decided.get(req.id)?.body.outcome ?? 'p';
  }

  /** An association request's state: `p`, or its latest step, and when it was decided. */
  stateOf(q: Rec): {
    readonly status: 'p' | 'c' | 'a' | 'r';
    readonly decidedAt: number | null;
    step?: Rec<AssociationDecisionBody>;
  } {
    const step = this.stepOf.get(q.id);
    if (!step) return { status: 'p', decidedAt: null };
    return {
      status: step.body.status,
      decidedAt: step.body.status === 'c' ? null : step.stamp,
      step,
    };
  }

  /** Whether the challenge of a `c` step has its answer. */
  answeredStep(step: Rec): boolean {
    const c = this.challengeOf.get(step.id);
    return c !== undefined && this.answered.has(c.id);
  }
}

/** Each daemon's index, fed by its store's additions. */
const indexes = new WeakMap<Peer, { ix: Promise<CeremonyIndex>; feed: () => readonly Rec[] }>();

/**
 * The peer's ceremony index, brought up to date: kept across calls on a daemon whose store says
 * what it adds (`Peer.tap`), and otherwise made from the log the caller read.
 */
export async function indexOf(
  peer: Peer,
  all: { records(): readonly Rec[] },
): Promise<CeremonyIndex> {
  if (!peer.tap) return new CeremonyIndex().add(all.records());
  let held = indexes.get(peer);
  if (!held) {
    // The feed starts before the store is read: a record added between is in both, taken once.
    const feed = peer.tap();
    const ix = peer.storage.log().then((log) => new CeremonyIndex().add(log));
    held = { ix, feed };
    indexes.set(peer, held);
  }
  const ix = await held.ix;
  return ix.add(held.feed());
}
