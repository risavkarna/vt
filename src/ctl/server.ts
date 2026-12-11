/**
 * The control endpoint: HTTP on 127.0.0.1, `POST /ctl` with a JSON body `{ verb, args }`, the
 * per-peer token in `x-vt-token` and the caller's role in `x-vt-role`. It hands every call to
 * `handle` (the one handler) and writes its reply as JSON.
 *
 * @module
 */

import { createServer, type IncomingMessage, type Server } from 'node:http';

import { constantTimeEqual, sha256Bytes } from '@cosys/crypto';

import type { Reply } from './protocol';

export type Dispatch = (
  role: string,
  verb: string,
  args: Record<string, unknown>,
) => Promise<Reply>;

const MAX_BODY = 65536;
const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);

function body(req: IncomingMessage): Promise<string | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        resolve(null);
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', () => resolve(null));
  });
}

const isPlain = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Serves the endpoint on an ephemeral loopback port. `onCall` sees the verb, status and time only. */
export function serveCtl(
  token: string,
  dispatch: Dispatch,
  onCall: (verb: string, status: number, ms: number) => void,
): Promise<{ server: Server; port: number }> {
  const want = sha256Bytes(utf8(token));
  const server = createServer(async (req, res) => {
    const began = performance.now();
    const finish = (reply: Reply, verb = '-'): void => {
      res.writeHead(reply.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(reply.body));
      onCall(verb, reply.status, Math.round(performance.now() - began));
    };
    const refuse = (status: number, name: string): void =>
      finish({ status, body: { ok: false, error: { name } } });
    const presented = req.headers['x-vt-token'];
    if (typeof presented !== 'string' || !constantTimeEqual(sha256Bytes(utf8(presented)), want))
      return refuse(401, 'Unauthorized');
    if (req.method !== 'POST' || req.url !== '/ctl') return refuse(404, 'NotFound');
    const text = await body(req);
    let parsed: unknown;
    try {
      parsed = text === null ? null : JSON.parse(text);
    } catch {
      parsed = null;
    }
    if (!isPlain(parsed)) return refuse(400, 'BadRequest');
    const { verb, args } = parsed;
    if (typeof verb !== 'string' || (args !== undefined && !isPlain(args)))
      return refuse(400, 'BadRequest');
    const role = req.headers['x-vt-role'];
    const reply = await dispatch(typeof role === 'string' ? role : '', verb, args ?? {});
    finish(reply, reply.status === 200 ? verb : '-');
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const at = server.address();
      if (typeof at !== 'object' || at === null) return reject(new Error('ctl: no address'));
      resolve({ server, port: at.port });
    });
  });
}
