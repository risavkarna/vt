/**
 * **As of: the rewrite both data layers read through** (ADR-37 §14; PLAN M56-15, M56-16).
 *
 * A row log is a table of signed rows (TApp's and Care's `entries`, the desk's `patient_entries`)
 * and the views over it. To read it as of a time, a query is put behind common table expressions
 * that SQLite reads before the schema's own objects: the table as its **cut** (the rows whose stamp,
 * the time in their ULID, ADR-35 §2, is at or before `asOf`), and each view over the table that the
 * query names as its own text over the cut, then only the rows whose `occurred_at` answers
 * `validAt`. Later table expressions read earlier ones, so a view's `FROM entries` reads the cut.
 * The views are read from `sqlite_master` by the handle that uses this (`viewsOver`), so a view
 * added later cannot read now by being left out.
 *
 * Pure: the handles (`@tapp/data/db/as-of`, the desk's `src/data/db/as-of.ts`) own the connection.
 *
 * @module
 */

/** When the content was true: an instant, or the interval `[from, to)`, as ISO 8601 with an offset. */
export type ValidAt = { readonly at: string } | { readonly from: string; readonly to: string };

/** What an as-of read asks: the record time (ISO 8601, or epoch milliseconds) and the valid time. */
export interface AsOf {
  /** Record time: the cut. Absent is everything held, a row stamped ahead of the clock included. */
  readonly asOf?: string | number;
  /** Valid time: which rows of the read are shown. Absent is all of them. */
  readonly validAt?: ValidAt;
  /**
   * A seal, as asked (`--as-of seal:<id>`; ADR-27 §10.4 as decided 2026-11-28, PLAN M64-17): the row
   * whose names the read is cut to. The handle that reads the log resolves it into `rows`.
   */
  readonly seal?: string;
  /** The cut as a set: exactly these rows of the log, as a seal names them. With `asOf`, both hold. */
  readonly rows?: readonly string[];
}

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** The first ten characters of a ULID stamped at `ms`: a cut's bound. */
export function ulidTimePrefix(ms: number): string {
  if (!Number.isInteger(ms) || ms < 0 || ms > 2 ** 48 - 1) {
    throw new RangeError(`no ULID time for ${ms}`);
  }
  let out = '';
  let rest = ms;
  for (let i = 0; i < 10; i++) {
    out = CROCKFORD[rest % 32] + out;
    rest = Math.floor(rest / 32);
  }
  return out;
}

/** A record time as epoch milliseconds. */
export function recordTime(asOf: string | number): number {
  const ms = typeof asOf === 'number' ? asOf : Date.parse(asOf);
  if (!Number.isFinite(ms)) throw new RangeError(`not a time: ${String(asOf)}`);
  return ms;
}

/** A view over a row log: its name and the select its `CREATE VIEW` holds. */
export interface LogView {
  readonly name: string;
  readonly body: string;
}

const reads = (table: string) => new RegExp(`\\b(?:FROM|JOIN)\\s+"?${table}"?(?![\\w])`, 'i');

/** The views over `table` among `sqlite_master`'s rows (`name`, `sql`), with the select each wraps. */
export function viewsOver(rows: readonly (readonly unknown[])[], table: string): LogView[] {
  return rows
    .map(([name, text]) => ({ name: String(name), text: String(text) }))
    .filter(({ text }) => reads(table).test(text))
    .map(({ name, text }) => ({
      name,
      body: text.replace(/^\s*CREATE\s+VIEW\s+"?[\w]+"?\s+AS\s*/i, ''),
    }));
}

const names = (query: string, name: string) => new RegExp(`\\b${name}\\b`).test(query);

function validFilter(validAt: ValidAt | undefined): { where: string; params: unknown[] } | null {
  if (validAt === undefined) return null;
  if ('at' in validAt) {
    return { where: 'julianday(occurred_at) = julianday(?)', params: [validAt.at] };
  }
  return {
    where: 'julianday(occurred_at) >= julianday(?) AND julianday(occurred_at) < julianday(?)',
    params: [validAt.from, validAt.to],
  };
}

/**
 * `query` read as of `asOf` over the log `table`, its `views`, and its `indexes`: tables keyed by a
 * row of the log in their `entry_id` (ADR-23 §3's `entry_refs`), cut by that row's stamp so a link
 * from after the cut is not read either. Its parameters come first.
 */
export function withAsOf(
  query: string,
  asOf: AsOf,
  views: readonly LogView[],
  table: string,
  indexes: readonly string[] = [],
): { sql: string; params: unknown[] } {
  const shadowed = views.filter((view) => names(query, view.name));
  const cutting = asOf.asOf !== undefined || asOf.rows !== undefined;
  const cutIndexes = cutting ? indexes.filter((index) => names(query, index)) : [];
  const cut = cutting && (shadowed.length > 0 || names(query, table));
  if (!cut && shadowed.length === 0 && cutIndexes.length === 0) return { sql: query, params: [] };
  const parts: string[] = [];
  const params: unknown[] = [];
  const bound = asOf.asOf === undefined ? null : ulidTimePrefix(recordTime(asOf.asOf));
  // The cut's test on a row's id (`column`): its stamp at or before the bound, and, for a seal, one of
  // the rows it names.
  const within = (column: string): { where: string; params: unknown[] } => {
    const tests: string[] = [];
    const values: unknown[] = [];
    if (bound !== null) {
      tests.push(`substr(${column}, 1, 10) <= ?`);
      values.push(bound);
    }
    if (asOf.rows !== undefined) {
      tests.push(asOf.rows.length === 0 ? '0' : `${column} IN (${asOf.rows.map(() => '?').join(', ')})`);
      values.push(...asOf.rows);
    }
    return { where: tests.join(' AND '), params: values };
  };
  if (cut) {
    const test = within('id');
    parts.push(`"${table}" AS (SELECT * FROM main."${table}" WHERE ${test.where})`);
    params.push(...test.params);
  }
  for (const index of cutIndexes) {
    const test = within('entry_id');
    parts.push(`"${index}" AS (SELECT * FROM main."${index}" WHERE ${test.where})`);
    params.push(...test.params);
  }
  const filter = validFilter(asOf.validAt);
  for (const view of shadowed) {
    parts.push(
      filter === null
        ? `"${view.name}" AS (${view.body})`
        : `"${view.name}" AS (SELECT * FROM (${view.body}) WHERE ${filter.where})`,
    );
    if (filter !== null) params.push(...filter.params);
  }
  const leading = /^\s*with\s+(recursive\s+)?/i.exec(query);
  const head = `WITH ${leading?.[1] ? 'RECURSIVE ' : ''}${parts.join(', ')}`;
  return leading
    ? { sql: `${head}, ${query.slice(leading[0].length)}`, params }
    : { sql: `${head} ${query}`, params };
}

/** Thrown for a write through an as-of handle: the record as it stood is not a place to write. */
export class AsOfWriteError extends Error {
  override name = 'AsOfWriteError';
  constructor() {
    super('the record as of a time is read-only');
  }
}

const WRITE =
  /^\s*(insert(?:\s+or\s+\w+)?\s+into|replace\s+into|update(?:\s+or\s+\w+)?|delete\s+from)\s+(?:main\.)?"?(\w+)"?/i;
const CONTROL = /^\s*(begin|commit|rollback|savepoint|release)\b/i;
const READ = /^\s*(with|select)\b/i;

/** A write an as-of handle lets through: an insert into one named table, and why. */
export interface AllowedWrite {
  readonly table: string;
  readonly why: string;
}

/**
 * Whether a statement may go through an as-of handle. A read may; so may transaction control; and
 * so may an insert into a table `allowed` names, which is the whole list of what a read writes
 * (a key made on first use, a read's audit line, C4). Every other write is refused, the log and
 * its index above all: the record as it stood is not a place to write.
 */
export function mayRunAsOf(query: string, allowed: readonly AllowedWrite[]): boolean {
  if (READ.test(query) || CONTROL.test(query)) return true;
  const match = WRITE.exec(query);
  if (match === null) return false;
  const verb = match[1]!.toLowerCase();
  return verb.startsWith('insert') && allowed.some((entry) => entry.table === match[2]);
}

/** Whether a statement is a read, which the rewrite applies to. */
export const isRead = (query: string): boolean => READ.test(query);

/** The query that lists a database's views. */
export const VIEWS_QUERY = "SELECT name, sql FROM sqlite_master WHERE type = 'view'";

/** The usage fragment a read command gains in every command line (PLAN M56-17). */
export const AS_OF_USAGE = '[--as-of <ISO|now|seal:<id>>] [--valid-at <ISO|ISO/ISO>]';

const instantText = (value: string, flag: string): string => {
  if (!/^\d{4}-\d{2}-\d{2}T/.test(value) || !Number.isFinite(Date.parse(value))) {
    throw new RangeError(
      `--${flag} is an ISO 8601 time with its offset, as 2026-11-25T10:00:00+05:45`,
    );
  }
  return value;
};

/**
 * What `--as-of` and `--valid-at` ask, as typed: `--as-of` an instant or `now` (everything held),
 * `--valid-at` an instant or `<from>/<to>`. Throws a `RangeError` naming the flag for anything else.
 */
export function parseAsOf(asOf: string | undefined, validAt: string | undefined): AsOf {
  // `seal:<id>`: the rows a seal names, which the handle resolves (ADR-27 §10.4; PLAN M64-17).
  const seal = asOf?.startsWith('seal:') === true ? asOf.slice(5) : undefined;
  if (seal !== undefined && !/^[0-9A-HJKMNP-TV-Z]{26}$/.test(seal)) throw new RangeError('--as-of seal: names a row id');
  const at = asOf === undefined || asOf === 'now' || seal !== undefined ? undefined : instantText(asOf, 'as-of');
  let valid: ValidAt | undefined;
  if (validAt !== undefined) {
    const parts = validAt.split('/');
    if (parts.length === 1) valid = { at: instantText(parts[0]!, 'valid-at') };
    else if (parts.length === 2) {
      const from = instantText(parts[0]!, 'valid-at');
      const to = instantText(parts[1]!, 'valid-at');
      if (Date.parse(from) >= Date.parse(to))
        throw new RangeError('--valid-at ends after it starts');
      valid = { from, to };
    } else throw new RangeError('--valid-at is one time, or two joined by /');
  }
  return {
    ...(at === undefined ? {} : { asOf: at }),
    ...(valid === undefined ? {} : { validAt: valid }),
    ...(seal === undefined ? {} : { seal }),
  };
}

/** An as-of read as an audit line's detail, or nothing for a read of everything held (C4). */
export function asOfDetail(asOf: AsOf): string | undefined {
  const parts: string[] = [];
  if (asOf.seal !== undefined) parts.push(`as sealed by ${asOf.seal}`);
  if (asOf.asOf !== undefined) parts.push(`as of ${String(asOf.asOf)}`);
  if (asOf.validAt !== undefined) {
    parts.push(
      'at' in asOf.validAt
        ? `valid at ${asOf.validAt.at}`
        : `valid ${asOf.validAt.from}/${asOf.validAt.to}`,
    );
  }
  return parts.length === 0 ? undefined : parts.join('; ');
}

/**
 * **What an as-of read by time says it is** (ADR-37 §14 as amended 2026-11-27; PLAN M63-2): a cut
 * by stamps is what this device held then, read by the times its writers claimed, and not what was
 * so for every party, since a writer may backdate (`backdate_changes_outcome`). A read as of a seal
 * rests on rows every party agreed, and a read of everything held is the current read: neither
 * has this line.
 */
export function asHeld(asOf: AsOf): string | undefined {
  if (asOf.asOf === undefined || asOf.seal !== undefined) return undefined;
  return `as held: the record this device held as of ${String(asOf.asOf)}, by the times its writers stamped; a fact between parties is read as of its seal (--as-of seal:<id>)`;
}

/** The options a read that takes a time cut declares. */
export const TIME_CUT_OPTIONS: readonly string[] = ['as-of', 'valid-at'];

/**
 * The refusal of `--as-of` or `--valid-at` by a command that cannot honour them: never answered as
 * of now in their place (PLAN M56-17). A read that keeps no record time says why in `reason`; any
 * other command is not a read of the record.
 */
export function noTimeCut(reason: string | undefined): string {
  return reason === undefined
    ? 'refused: this command has no time cut: it is not a read of the record'
    : `refused: this read has no time cut: ${reason}`;
}
