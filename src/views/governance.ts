/**
 * vt's reads of the network and its administration, over its own records: what the `network` and
 * `admin` verbs answer (plan tasks 1.4 and 2.1). They give upstream's answers for every state, read
 * through T (law G3): `test/translation/network.test.ts` checks that against upstream's reads in
 * `src/translation/upstream.ts`.
 *
 * - **The network** is its live record: the `network` record no later one supersedes, read once the
 *   authority it is `of` is held. Its open proposal is the `network_proposal` no close names: one
 *   under the network's name first, then the highest revision. Upstream shows `signers: 0` for every
 *   proposal; vt leaves the count to the signing sessions of plan 2.1.
 * - **The current administration** of an authority at time `now` is its latest `admin` record in
 *   effect by `now` that no `admin_cancellation` cancels. Its officers are the `officer` records of
 *   it, in user order.
 *
 * @module
 */

import { targets, type Rec, type View } from '@cosys/meta';

import {
  ADMIN,
  ADMIN_CANCELLATION,
  AUTHORITY,
  NETWORK,
  NETWORK_PROPOSAL,
  NETWORK_PROPOSAL_CLOSE,
  OFFICER,
  key,
} from '../concepts';
import {
  id8,
  imageRefOf,
  thresholdsOf,
  type AdminAnswer,
  type NetworkAnswer,
} from '../translation/upstream';

type Body = Readonly<Record<string, unknown>>;

const of = (records: readonly Rec<unknown>[], concept: string): Rec<Body>[] =>
  (records as readonly Rec<Body>[]).filter((r) => r.concept === concept);

const array = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);

/** The records of a concept no other record of it supersedes; the latest stamp, then id, first. */
function live(records: readonly Rec<unknown>[], concept: string): Rec<Body>[] {
  const all = of(records, concept);
  const gone = new Set(all.flatMap((r) => targets(r, 'supersedes')));
  return all
    .filter((r) => !gone.has(r.id))
    .sort((a, b) => b.stamp - a.stamp || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
}

/** The open proposal shown: one under the current name first, then the highest revision, then by name. */
function pickProposal<P extends { name: unknown; revision: unknown }>(
  open: readonly P[],
  current: unknown,
): P | undefined {
  const rank = (p: P): number => (p.name === current ? 0 : 1);
  const name = (p: P): string => String(p.name);
  return [...open].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      Number(b.revision) - Number(a.revision) ||
      (name(a) < name(b) ? -1 : name(a) > name(b) ? 1 : 0),
  )[0];
}

/** The `network` verb's reading of the network's settings; `null` before the network is founded. */
export const networkView: View<NetworkAnswer | null, unknown> = {
  name: 'network',
  of: (records) => {
    const net = live(records, key(NETWORK))[0];
    if (!net) return null;
    const authorities = new Set(of(records, key(AUTHORITY)).map((a) => a.id));
    if (!targets(net, 'of').some((t) => authorities.has(t))) return null;
    const n = net.body;
    const closed = new Set(
      of(records, key(NETWORK_PROPOSAL_CLOSE)).flatMap((r) => targets(r, 'closes')),
    );
    const open = of(records, key(NETWORK_PROPOSAL))
      .filter((p) => !closed.has(p.id))
      .map((p) => ({ name: p.body.name, revision: p.body.revision, body: p.body }));
    const p = pickProposal(open, n.name);
    return {
      name: n.name ?? null,
      imageUrl: imageRefOf(n.image)?.url ?? null,
      relays: array(n.relays).length,
      policies: {
        electionType: n.electionType ?? null,
        numberRequiredTSAs: n.tsaNeed ?? null,
        tsaUrls: array(n.tsas).map((t) => (t as { url?: unknown } | null)?.url ?? null),
      },
      proposed: p
        ? {
            name: p.name ?? null,
            revision: Number(p.revision),
            relays: array(p.body.relays).length,
            electionType: p.body.electionType ?? null,
            numberRequiredTSAs: p.body.tsaNeed ?? null,
          }
        : null,
    };
  },
};

/** The `admin` verb's reading of an authority's current administration at `now` (ms). */
export function adminView(authority: string, now: number): View<AdminAnswer | null, unknown> {
  return {
    name: `admin of ${id8(authority)}`,
    of: (records) => {
      const cancelled = new Set(
        of(records, key(ADMIN_CANCELLATION)).flatMap((r) => targets(r, 'cancels')),
      );
      let current: Rec<Body> | undefined;
      for (const a of of(records, key(ADMIN))) {
        const at = a.body.effectiveAt;
        if (a.body.authority !== authority || typeof at !== 'number' || at > now) continue;
        if (cancelled.has(a.id)) continue;
        if (!current || at > (current.body.effectiveAt as number)) current = a;
      }
      if (!current) return null;
      const officers = of(records, key(OFFICER))
        .filter((o) => targets(o, 'of').includes(current.id))
        .sort((a, b) => {
          const [x, y] = [String(a.body.user), String(b.body.user)];
          return x < y ? -1 : x > y ? 1 : 0;
        });
      return {
        authorityId8: id8(authority),
        officers: officers.map((o) => ({
          id8: id8(String(o.body.user)),
          title: o.body.title ?? null,
          scopes: o.body.scopes ?? [],
        })),
        thresholds: thresholdsOf(current.body.thresholds ?? []),
      };
    },
  };
}
