/**
 * The conversion for the network and its governance (plan task 1.4, first slice; ADR-0007 as amended
 * 2026-12-11): upstream's `Authority`, `Network`, `Admin`, `Officer`, `AdminCancellation`,
 * `ProposedNetwork` and `RevisionCancellation` rows to vt's `authority`, `network`, `admin`,
 * `officer`, `admin_cancellation`, `network_proposal` and `network_proposal_close` records, and back.
 *
 * Each table names its columns and the body field each becomes. A column that is `null` leaves its
 * field out; a JSON column becomes the value it holds; a canonical datetime (`2026-12-11T09:30:00`,
 * UTC, to the second) becomes milliseconds since the epoch. A converted record keeps the row
 * record's id, entity and refs, so relations land where they did (law G1). `Network.Hash` is
 * `H16(Id)`, which vt computes, so the conversion leaves it out and the back-map computes it.
 *
 * The back-map gives the row again (law A2) for every row upstream's engines write: JSON columns as
 * `JSON.stringify` writes them, datetimes to the second, and `Hash` equal to `H16(Id)`.
 *
 * @module
 */

// `@cosys/meta` names the shape `Translation`; vt calls it a conversion (2026-12-17).
import type { Translation as Conversion } from '@cosys/meta';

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
import { sha256 } from '../records';
import { rowConcept, type Row, type SqlValue } from './upstream';

/** How a column's value becomes a body field's, and back. */
type Kind = 'text' | 'int' | 'json' | 'datetime';

interface Column {
  readonly col: string;
  readonly field: string;
  readonly kind: Kind;
}

/** A column the conversion leaves out because the back-map computes it from the body. */
interface Derived {
  readonly col: string;
  readonly from: (body: Readonly<Record<string, unknown>>) => SqlValue;
}

interface TableMap {
  readonly concept: string;
  readonly columns: readonly Column[];
  readonly derived?: readonly Derived[];
}

const c = (col: string, field: string, kind: Kind = 'text'): Column => ({
  col,
  field,
  kind,
});

/** vote-engine's `H16`: the first 16 bytes of SHA-256 of the text, as hex. */
export const h16 = (text: string): string => sha256(text).slice(0, 32);

const CANONICAL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/;

/** A canonical datetime as milliseconds since the epoch. */
export function msOf(canonical: string): number {
  if (!CANONICAL.test(canonical)) throw new Error(`not a canonical datetime: ${canonical}`);
  return new Date(`${canonical}Z`).getTime();
}

/** Milliseconds since the epoch as a canonical datetime, to the second. */
export const canonicalOf = (ms: number): string => new Date(ms).toISOString().slice(0, 19);

/** Each converted table, by its name upstream. */
export const NETWORK_TABLES: Readonly<Record<string, TableMap>> = {
  Authority: {
    concept: key(AUTHORITY),
    columns: [
      c('Id', 'id'),
      c('Name', 'name'),
      c('DomainName', 'domain'),
      c('ImageRef', 'image', 'json'),
    ],
  },
  Network: {
    concept: key(NETWORK),
    columns: [
      c('Id', 'id'),
      c('PrimaryAuthorityId', 'authority'),
      c('Name', 'name'),
      c('ImageRef', 'image', 'json'),
      c('Relays', 'relays', 'json'),
      c('TimestampAuthorities', 'tsas', 'json'),
      c('NumberRequiredTSAs', 'tsaNeed', 'int'),
      c('ElectionType', 'electionType'),
    ],
    derived: [
      {
        col: 'Hash',
        from: (b) => (typeof b.id === 'string' ? h16(b.id) : null),
      },
    ],
  },
  Admin: {
    concept: key(ADMIN),
    columns: [
      c('AuthorityId', 'authority'),
      c('EffectiveAt', 'effectiveAt', 'datetime'),
      c('ThresholdPolicies', 'thresholds', 'json'),
    ],
  },
  Officer: {
    concept: key(OFFICER),
    columns: [
      c('AuthorityId', 'authority'),
      c('AdminEffectiveAt', 'admin', 'datetime'),
      c('UserId', 'user'),
      c('Title', 'title'),
      c('Scopes', 'scopes', 'json'),
    ],
  },
  AdminCancellation: {
    concept: key(ADMIN_CANCELLATION),
    columns: [
      c('AuthorityId', 'authority'),
      c('AdminEffectiveAt', 'admin', 'datetime'),
      c('UserId', 'user'),
    ],
  },
  ProposedNetwork: {
    concept: key(NETWORK_PROPOSAL),
    columns: [
      c('Name', 'name'),
      c('Revision', 'revision', 'int'),
      c('ImageRef', 'image', 'json'),
      c('Relays', 'relays', 'json'),
      c('TimestampAuthorities', 'tsas', 'json'),
      c('NumberRequiredTSAs', 'tsaNeed', 'int'),
      c('ElectionType', 'electionType'),
    ],
  },
  RevisionCancellation: {
    concept: key(NETWORK_PROPOSAL_CLOSE),
    columns: [
      c('Name', 'name'),
      c('Revision', 'revision', 'int'),
      c('CancelledAt', 'at', 'datetime'),
    ],
  },
};

function there(kind: Kind, v: string | number): unknown {
  switch (kind) {
    case 'text':
    case 'int':
      return v;
    case 'json':
      return JSON.parse(String(v)) as unknown;
    case 'datetime':
      return msOf(String(v));
  }
}

function back(kind: Kind, v: unknown): SqlValue {
  switch (kind) {
    case 'text':
      return String(v);
    case 'int':
      return v as number;
    case 'json':
      return JSON.stringify(v);
    case 'datetime':
      return canonicalOf(v as number);
  }
}

const byConcept = new Map(
  Object.entries(NETWORK_TABLES).map(([table, m]) => [m.concept, { table, ...m }]),
);

const toBody = (table: string, row: Row): Record<string, unknown> => {
  const m = NETWORK_TABLES[table];
  if (!m) throw new Error(`no conversion for upstream table ${table}`);
  const out: Record<string, unknown> = {};
  for (const { col, field, kind } of m.columns) {
    const v = row[col];
    if (v !== null && v !== undefined) out[field] = there(kind, v);
  }
  return out;
};

const toRow = (concept: string, body: Readonly<Record<string, unknown>>): Row => {
  const m = byConcept.get(concept);
  if (!m) throw new Error(`the conversion has no back-map for ${concept}`);
  const out: Record<string, SqlValue> = {};
  for (const { col, field, kind } of m.columns) {
    const v = body[field];
    out[col] = v === undefined ? null : back(kind, v);
  }
  for (const d of m.derived ?? []) out[d.col] = d.from(body);
  return out;
};

const tableOf = new Map(Object.keys(NETWORK_TABLES).map((t) => [rowConcept(t), t]));

/** The back-map: vt's records of these concepts to upstream's rows. */
const BACK: Conversion<Readonly<Record<string, unknown>>, Row> = {
  name: 'conversion⁻¹ network family',
  concepts: Object.fromEntries(
    Object.entries(NETWORK_TABLES).map(([table, m]) => [m.concept, rowConcept(table)]),
  ),
  body: (concept, body) => toRow(concept, body),
};

/** The conversion on the network family: upstream's rows to vt's records, with the back-map. */
export const NETWORK_CONVERSION: Conversion<Row, Readonly<Record<string, unknown>>> = {
  name: 'conversion network family',
  concepts: Object.fromEntries(
    Object.entries(NETWORK_TABLES).map(([table, m]) => [rowConcept(table), m.concept]),
  ),
  body: (concept, row) => toBody(tableOf.get(concept) ?? concept, row),
  back: BACK,
};
