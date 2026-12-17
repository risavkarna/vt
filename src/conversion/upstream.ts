/**
 * Upstream VoteTorrent's state as records, the left side of the conversion (plan task 1.4,
 * ADR-0007, ADR-0009).
 *
 * A row of an upstream table is a record of the concept `upstream/<Table>@1`. Its body is the row's
 * columns exactly as upstream's engines write them, SQL `null` included. Its refs are the row's
 * foreign keys, named by the relation vt gives them (`of`, `cancels`), each pointing at the record of
 * the row it names when the state holds that row. Such records are never signed, stored or sent:
 * they let `@cosys/meta`'s round trip and naturality laws read upstream's rows as they are.
 *
 * Upstream's reads are here too, written from what its engines select (vote-engine's
 * `NetworkEngine.getDetails` and `AuthorityEngine.getAdminDetails`, and the `CurrentAdmin` view of
 * `upstream/gotchoices/votetorrent/packages/vote-core/schema/votetorrent.qsql`), so that a view vt
 * computes from the conversion of a state can be compared with the one upstream computes from the state itself
 * (law G3). They read only what the `network` and `admin` verbs answer.
 *
 * @module
 */

import { PenLog, type Rec } from '@cosys/meta';

import { idOf } from '../records';

/** A column's value as upstream's rows hold it. */
export type SqlValue = string | number | null;

/** A row: column name to value. */
export type Row = Readonly<Record<string, SqlValue>>;

/** Upstream's state: each table's rows. A table the state does not name has none. */
export type UpstreamState = Readonly<Partial<Record<string, readonly Row[]>>>;

/** The author of every row record: rows name no author, so one name stands for upstream. */
export const UPSTREAM = 'upstream';

/** The concept key of a row of `table`. */
export const rowConcept = (table: string): string => `upstream/${table}@1`;

/** A foreign key: the relation it is, the table it names, and its columns there and here. */
interface ForeignKey {
  readonly role: string;
  readonly table: string;
  /** Column of the named table to column of this one. */
  readonly on: Readonly<Record<string, string>>;
}

interface Shape {
  /** The entity a row is about, from its primary key. */
  readonly entity: (row: Row) => string;
  readonly refs: readonly ForeignKey[];
}

const s = (v: SqlValue | undefined): string => String(v);

/**
 * The tables the conversion covers so far, in an order where a foreign key names only an earlier table. The
 * entity of each row comes from its primary key, as the schema declares it.
 */
export const SHAPES: Readonly<Record<string, Shape>> = {
  Authority: { entity: (r) => `authority/${s(r.Id)}`, refs: [] },
  Admin: {
    entity: (r) => `authority/${s(r.AuthorityId)}/admin/${s(r.EffectiveAt)}`,
    refs: [{ role: 'of', table: 'Authority', on: { Id: 'AuthorityId' } }],
  },
  // `primary key ()`: one network per database, so the network is the entity.
  Network: {
    entity: (r) => `network/${s(r.Id)}`,
    refs: [{ role: 'of', table: 'Authority', on: { Id: 'PrimaryAuthorityId' } }],
  },
  Officer: {
    entity: (r) =>
      `authority/${s(r.AuthorityId)}/admin/${s(r.AdminEffectiveAt)}/officer/${s(r.UserId)}`,
    refs: [
      {
        role: 'of',
        table: 'Admin',
        on: { AuthorityId: 'AuthorityId', EffectiveAt: 'AdminEffectiveAt' },
      },
    ],
  },
  AdminCancellation: {
    entity: (r) => `authority/${s(r.AuthorityId)}/admin/${s(r.AdminEffectiveAt)}/cancellation`,
    refs: [
      {
        role: 'cancels',
        table: 'Admin',
        on: { AuthorityId: 'AuthorityId', EffectiveAt: 'AdminEffectiveAt' },
      },
    ],
  },
  ProposedNetwork: { entity: (r) => `network-proposal/${s(r.Name)}/${s(r.Revision)}`, refs: [] },
  RevisionCancellation: {
    entity: (r) => `network-proposal/${s(r.Name)}/${s(r.Revision)}/cancellation`,
    refs: [
      { role: 'closes', table: 'ProposedNetwork', on: { Name: 'Name', Revision: 'Revision' } },
    ],
  },
};

/** One row as a record of its table. `refs` are the records its foreign keys name. */
export function rowRecord(table: string, row: Row, refs: Rec['refs'] = []): Rec<Row> {
  const shape = SHAPES[table];
  if (!shape) throw new Error(`no shape for upstream table ${table}`);
  const content = {
    concept: rowConcept(table),
    author: UPSTREAM,
    stamp: 0,
    entity: shape.entity(row),
    refs,
    body: row,
  };
  return { id: idOf(content), ...content };
}

/** Upstream's state as a log of row records, each foreign key a ref to the row it names. */
export function upstreamLog(state: UpstreamState): PenLog<Row> {
  const built = new Map<string, Rec<Row>[]>();
  const out: Rec<Row>[] = [];
  for (const [table, shape] of Object.entries(SHAPES)) {
    const recs: Rec<Row>[] = [];
    for (const row of state[table] ?? []) {
      const refs: { role: string; target: string }[] = [];
      for (const fk of shape.refs) {
        const target = (built.get(fk.table) ?? []).find((t) =>
          Object.entries(fk.on).every(([there, here]) => t.body[there] === row[here]),
        );
        if (target) refs.push({ role: fk.role, target: target.id });
      }
      recs.push(rowRecord(table, row, refs));
    }
    built.set(table, recs);
    out.push(...recs);
  }
  for (const table of Object.keys(state))
    if (!(table in SHAPES)) throw new Error(`no conversion for upstream table ${table} yet`);
  return PenLog.of(out);
}

/** The rows of one table in a log of row records, in primary key order (a table scan's order). */
export function rowsOf(records: readonly Rec<unknown>[], table: string): Rec<Row>[] {
  const concept = rowConcept(table);
  return (records as readonly Rec<Row>[])
    .filter((r) => r.concept === concept)
    .sort((a, b) => (a.entity < b.entity ? -1 : a.entity > b.entity ? 1 : 0));
}

// Upstream's reads.

/** vote-engine's `parseJsonOr`: a column's JSON, or the fallback when it is null or not JSON. */
export function parseJsonOr<T>(value: unknown, fallback: T): T {
  if (value === null || value === undefined) return fallback;
  if (typeof value !== 'string') return value as T;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

/** An image reference as upstream reads one: a URL, a content id, or both; nothing when blank. */
export function imageRefOf(value: unknown): { url?: string; cid?: string } | undefined {
  if (typeof value === 'string') return value.trim() !== '' ? { url: value } : undefined;
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const { url, cid } = value as { url?: unknown; cid?: unknown };
  const ref = {
    ...(typeof url === 'string' && url.trim() !== '' ? { url } : {}),
    ...(typeof cid === 'string' && cid.trim() !== '' ? { cid } : {}),
  };
  return ref.url !== undefined || ref.cid !== undefined ? ref : undefined;
}

/** What the `network` verb answers about the network's own row. */
export interface NetworkAnswer {
  readonly name: unknown;
  readonly imageUrl: string | null;
  readonly relays: number;
  readonly policies: {
    readonly electionType: unknown;
    readonly numberRequiredTSAs: unknown;
    readonly tsaUrls: readonly unknown[];
  };
  /** The open revision proposal shown, if any. */
  readonly proposed: {
    readonly name: unknown;
    readonly revision: unknown;
    readonly relays: number;
    readonly electionType: unknown;
    readonly numberRequiredTSAs: unknown;
    /** Upstream's engine lists no signers for a proposal (`signers: []`), so this is always 0. */
    readonly signers?: number;
  } | null;
}

/** The first 8 characters of an id, as upstream's verbs show ids. */
export const id8 = (id: string): string => id.slice(0, 8);

/** What the `admin` verb answers about the current administration. */
export interface AdminAnswer {
  readonly authorityId8: string;
  readonly officers: readonly {
    readonly id8: string;
    readonly title: unknown;
    readonly scopes: unknown;
  }[];
  readonly thresholds: Readonly<Record<string, unknown>>;
}

/** Thresholds by scope, as the `admin` verb shows them: the last policy for a scope wins. */
export const thresholdsOf = (policies: unknown): Record<string, unknown> =>
  Object.fromEntries(
    (Array.isArray(policies) ? (policies as { policy?: unknown; threshold?: unknown }[]) : []).map(
      (p) => [String(p?.policy), p?.threshold],
    ),
  );

/** Upstream's `network` read: the network row, or `null` when the state holds none. */
export function upstreamNetwork(records: readonly Rec<unknown>[]): NetworkAnswer | null {
  const n = rowsOf(records, 'Network')[0]?.body;
  if (!n) return null;
  // `Primary authority not found`: a replica can hold the network before its authority arrives.
  if (!rowsOf(records, 'Authority').some((a) => a.body.Id === n.PrimaryAuthorityId)) return null;
  const tsas = parseJsonOr<{ url?: unknown }[]>(n.TimestampAuthorities, []);
  const cancelled = new Set(
    rowsOf(records, 'RevisionCancellation').map(
      (c) => `${s(c.body.Name)}\u0000${s(c.body.Revision)}`,
    ),
  );
  const open = rowsOf(records, 'ProposedNetwork')
    .map((p) => p.body)
    .filter((p) => !cancelled.has(`${s(p.Name)}\u0000${s(p.Revision)}`))
    .map((p) => ({ name: p.Name, revision: p.Revision, row: p }));
  // `order by case when Name = :name then 0 else 1 end, Revision desc limit 1`, a stable sort over
  // rows in primary key order.
  const rank = (x: { name: unknown }): number => (x.name === n.Name ? 0 : 1);
  const p = [...open].sort(
    (a, b) => rank(a) - rank(b) || Number(b.revision) - Number(a.revision),
  )[0];
  return {
    name: n.Name,
    imageUrl: imageRefOf(parseJsonOr<unknown>(n.ImageRef, undefined))?.url ?? null,
    relays: parseJsonOr<unknown[]>(n.Relays, []).length,
    policies: {
      electionType: n.ElectionType,
      numberRequiredTSAs: n.NumberRequiredTSAs,
      tsaUrls: tsas.map((t) => t?.url ?? null),
    },
    proposed: p
      ? {
          name: p.name,
          revision: Number(p.revision),
          relays: parseJsonOr<unknown[]>(p.row.Relays, []).length,
          electionType: p.row.ElectionType,
          numberRequiredTSAs: p.row.NumberRequiredTSAs,
          signers: 0,
        }
      : null,
  };
}

/**
 * Upstream's `admin` read for one authority at the canonical time `now`: `CurrentAdmin` is the
 * latest administration in effect at `now` that no cancellation names; its officers are the
 * `Officer` rows under it. `null` when there is none, where upstream refuses `Admin not found`.
 */
export function upstreamAdmin(
  records: readonly Rec<unknown>[],
  authority: string,
  now: string,
): AdminAnswer | null {
  const cancelled = new Set(
    rowsOf(records, 'AdminCancellation').map(
      (c) => `${s(c.body.AuthorityId)}\u0000${s(c.body.AdminEffectiveAt)}`,
    ),
  );
  let current: Row | undefined;
  for (const { body: a } of rowsOf(records, 'Admin')) {
    if (a.AuthorityId !== authority || a.EffectiveAt === null) continue;
    if (s(a.EffectiveAt) > now) continue;
    if (cancelled.has(`${s(a.AuthorityId)}\u0000${s(a.EffectiveAt)}`)) continue;
    if (!current || s(a.EffectiveAt) > s(current.EffectiveAt)) current = a;
  }
  if (!current) return null;
  const officers = rowsOf(records, 'Officer')
    .map((o) => o.body)
    .filter((o) => o.AuthorityId === authority && o.AdminEffectiveAt === current.EffectiveAt);
  return {
    authorityId8: id8(authority),
    officers: officers.map((o) => ({
      id8: id8(s(o.UserId)),
      title: o.Title,
      scopes: parseJsonOr<unknown>(o.Scopes, []),
    })),
    thresholds: thresholdsOf(parseJsonOr<unknown>(current.ThresholdPolicies, [])),
  };
}
