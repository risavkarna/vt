/**
 * Mailboxes on CouchDB (ADR-0010 §2, plan task 7.2): the default stack keeps each party's mailbox
 * as one CouchDB database, run on k3s beside the relay, as tda's peer network does (tda ADR-15).
 *
 * - **One database per party**, named `vt_mbox_` and the first 40 hex digits of the SHA-256 of the
 *   party's address, so any address maps to a legal, lower-case database name and two addresses
 *   never share one.
 * - **One document per record**, its `_id` the SHA-256 of the record's wire form. The same record
 *   deposited twice is kept once (a 409 on the second PUT), and two different records that claim one
 *   record id are kept apart, as every courier keeps them (`courier.ts`).
 * - **Deleted on collection.** `collect` reads the documents it found and deletes exactly those, so
 *   a deposit that lands between the read and the delete stays for the next collection. The
 *   database itself stays, empty, and an empty one does not count against `MAILBOXES`. A mailbox is
 *   transport, not a fact store: the pen rule binds the parties' stores, and a record that reaches
 *   its party is kept there (ADR-0001).
 * - **The same limits as every courier**: `MAILBOX_BYTES` per mailbox, `MAILBOXES` mailboxes.
 *
 * `withMailboxes` puts these mailboxes behind any courier's direct path, so iroh (or, in tests, the
 * loopback relay) sends and CouchDB holds what waits. The server's URL may carry credentials; it is
 * never logged or put in an error.
 *
 * @module
 */

import { createHash } from 'node:crypto';

import type { Rec } from '@cosys/meta';

import {
  CourierError,
  MAILBOXES,
  MAILBOX_BYTES,
  PARTY,
  checked,
  ordered,
  type CourierBox,
  type Deposited,
} from './courier';

/** Where waiting records are kept: the in-memory `Mailboxes`, or CouchDB. */
export interface MailboxStore {
  deposit(to: string, json: string): Promise<Deposited>;
  /** Empties the party's mailbox: what it held, as wire forms. */
  collect(party: string): Promise<string[]>;
}

const sha = (s: string): string => createHash('sha256').update(s).digest('hex');

export const PREFIX = 'vt_mbox_';
export const mailboxDb = (party: string): string => `${PREFIX}${sha(party).slice(0, 40)}`;

interface Doc {
  readonly _id: string;
  readonly _rev: string;
  readonly json?: string;
}

/** A CouchDB server's HTTP API, the part mailboxes use. */
export class CouchMailboxes implements MailboxStore {
  private readonly base: string;
  private readonly auth: string | null;

  /** `url` is the server's root, such as `http://user:pass@couch.vt.svc:5984`. */
  constructor(url: string) {
    const u = new URL(url);
    this.auth =
      u.username || u.password
        ? `Basic ${Buffer.from(`${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`).toString('base64')}`
        : null;
    u.username = '';
    u.password = '';
    this.base = u.toString().replace(/\/$/, '');
  }

  private async call(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ status: number; json: unknown }> {
    const headers: Record<string, string> = { accept: 'application/json' };
    if (this.auth) headers['authorization'] = this.auth;
    if (body !== undefined) headers['content-type'] = 'application/json';
    let res: Response;
    try {
      res = await fetch(`${this.base}${path}`, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      throw new Error(`mailbox server unreachable (${method} ${path.split('/')[1] ?? ''})`);
    }
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { status: res.status, json };
  }

  private async docs(db: string): Promise<Doc[]> {
    const r = await this.call('GET', `/${db}/_all_docs?include_docs=true`);
    if (r.status === 404) return [];
    if (r.status !== 200) throw new Error(`mailbox read failed: ${r.status}`);
    const rows = (r.json as { rows?: { doc?: Doc }[] }).rows ?? [];
    return rows.flatMap((row) => (row.doc && typeof row.doc.json === 'string' ? [row.doc] : []));
  }

  /** How many of `boxes` hold anything. Collected mailboxes stay as empty databases. */
  private async inUse(boxes: readonly string[]): Promise<number> {
    if (boxes.length < MAILBOXES) return boxes.length;
    let n = 0;
    for (const db of boxes) {
      const r = await this.call('GET', `/${db}`);
      if (r.status === 200 && ((r.json as { doc_count?: number }).doc_count ?? 0) > 0) n++;
    }
    return n;
  }

  async deposit(to: string, json: string): Promise<Deposited> {
    if (!PARTY.test(to)) throw new CourierError('bad-party');
    const db = mailboxDb(to);
    const id = sha(json);
    const held = await this.docs(db);
    if (held.some((d) => d._id === id)) return 'deposited';
    if (held.length === 0) {
      const all = await this.call('GET', '/_all_dbs');
      const boxes = ((all.json as string[] | null) ?? []).filter((n) => n.startsWith(PREFIX));
      if (!boxes.includes(db) && (await this.inUse(boxes)) >= MAILBOXES)
        return { refused: 'mailbox-full' };
      const made = await this.call('PUT', `/${db}`);
      if (made.status !== 201 && made.status !== 202 && made.status !== 412)
        throw new Error(`mailbox create failed: ${made.status}`);
    }
    const bytes = held.reduce((n, d) => n + Buffer.byteLength(d.json ?? '', 'utf8'), 0);
    if (bytes + Buffer.byteLength(json, 'utf8') > MAILBOX_BYTES) return { refused: 'mailbox-full' };
    const put = await this.call('PUT', `/${db}/${id}`, { json });
    if (put.status === 201 || put.status === 202 || put.status === 409) return 'deposited';
    throw new Error(`mailbox write failed: ${put.status}`);
  }

  async collect(party: string): Promise<string[]> {
    const db = mailboxDb(party);
    const held = await this.docs(db);
    if (held.length === 0) return [];
    const del = await this.call('POST', `/${db}/_bulk_docs`, {
      docs: held.map((d) => ({ _id: d._id, _rev: d._rev, _deleted: true })),
    });
    if (del.status !== 201 && del.status !== 202)
      throw new Error(`mailbox delete failed: ${del.status}`);
    return held.map((d) => d.json as string);
  }
}

/** A courier whose mailboxes are `store`: `send` and `reachable` stay the inner courier's. */
export function withMailboxes<B>(inner: CourierBox<B>, store: MailboxStore): CourierBox<B> {
  let open = true;
  const live = (): void => {
    if (!open) throw new CourierError('closed');
  };
  return {
    party: inner.party,
    send: (to, record) => inner.send(to, record),
    deposit: async (to, record) => {
      live();
      return store.deposit(to, checked(to, record));
    },
    collect: async () => {
      live();
      return ordered((await store.collect(inner.party)).map((j) => JSON.parse(j) as Rec<B>));
    },
    reachable: (other) => inner.reachable(other),
    status: () => inner.status(),
    close: async () => {
      open = false;
      await inner.close();
    },
  };
}
