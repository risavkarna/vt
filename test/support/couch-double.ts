/**
 * A CouchDB double: the part of CouchDB's HTTP API that `CouchMailboxes` uses, in memory, over real
 * HTTP. It answers as CouchDB 3 does for these calls (status codes and bodies), so the courier
 * conformance suite can run the CouchDB mailboxes without a server. When `VT_COUCHDB_URL` is set the
 * suite runs against that server as well.
 */

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

interface Doc {
  _id: string;
  _rev: string;
  [k: string]: unknown;
}

export interface CouchDouble {
  readonly url: string;
  stop(): Promise<void>;
}

const body = (req: IncomingMessage): Promise<unknown> =>
  new Promise((done, fail) => {
    const parts: Buffer[] = [];
    req.on('data', (c: Buffer) => parts.push(c));
    req.on('end', () => {
      const text = Buffer.concat(parts).toString('utf8');
      try {
        done(text ? JSON.parse(text) : undefined);
      } catch (e) {
        fail(e);
      }
    });
    req.on('error', fail);
  });

export function startCouchDouble(user = 'vt', pass = 'secret'): Promise<CouchDouble> {
  const dbs = new Map<string, Map<string, Doc>>();
  let revs = 0;
  const want = `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;
  const reply = (res: ServerResponse, status: number, json: unknown): void => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(json));
  };
  const server = createServer((req, res) => {
    void (async () => {
      if (req.headers.authorization !== want)
        return reply(res, 401, { error: 'unauthorized', reason: 'Name or password is incorrect.' });
      const url = new URL(req.url ?? '/', 'http://x');
      const [name, id, ...rest] = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
      if (name === '_all_dbs' && req.method === 'GET')
        return reply(res, 200, [...dbs.keys()].sort());
      if (!name || rest.length > 0) return reply(res, 400, { error: 'bad_request' });
      const db = dbs.get(name);
      if (id === undefined) {
        if (req.method === 'PUT') {
          if (db) return reply(res, 412, { error: 'file_exists' });
          dbs.set(name, new Map());
          return reply(res, 201, { ok: true });
        }
        if (req.method === 'GET')
          return db
            ? reply(res, 200, { db_name: name, doc_count: db.size })
            : reply(res, 404, { error: 'not_found', reason: 'Database does not exist.' });
        return reply(res, 405, { error: 'method_not_allowed' });
      }
      if (!db) return reply(res, 404, { error: 'not_found', reason: 'Database does not exist.' });
      if (id === '_all_docs' && req.method === 'GET') {
        const docs = [...db.values()].sort((a, b) => (a._id < b._id ? -1 : 1));
        const withDocs = url.searchParams.get('include_docs') === 'true';
        return reply(res, 200, {
          total_rows: docs.length,
          offset: 0,
          rows: docs.map((d) => ({
            id: d._id,
            key: d._id,
            value: { rev: d._rev },
            ...(withDocs ? { doc: d } : {}),
          })),
        });
      }
      if (id === '_bulk_docs' && req.method === 'POST') {
        const { docs } = (await body(req)) as { docs: (Doc & { _deleted?: boolean })[] };
        return reply(
          res,
          201,
          docs.map((d) => {
            const have = db.get(d._id);
            if (!d._deleted) return { id: d._id, error: 'bad_request' };
            if (!have || have._rev !== d._rev) return { id: d._id, error: 'conflict' };
            db.delete(d._id);
            return { ok: true, id: d._id, rev: `${++revs}-x` };
          }),
        );
      }
      if (req.method === 'PUT') {
        const doc = (await body(req)) as Record<string, unknown>;
        if (db.has(id))
          return reply(res, 409, { error: 'conflict', reason: 'Document update conflict.' });
        const rev = `1-${++revs}`;
        db.set(id, { ...doc, _id: id, _rev: rev });
        return reply(res, 201, { ok: true, id, rev });
      }
      return reply(res, 405, { error: 'method_not_allowed' });
    })().catch(() => reply(res, 500, { error: 'internal' }));
  });
  return new Promise((done) =>
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      done({
        url: `http://${user}:${pass}@127.0.0.1:${port}`,
        stop: () =>
          new Promise<void>((ok) => {
            server.closeAllConnections();
            server.close(() => ok());
          }),
      });
    }),
  );
}
