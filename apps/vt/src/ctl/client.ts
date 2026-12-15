/**
 * One call to a daemon by its directory. It never throws: a daemon it cannot reach is a reply
 * with status 0 and an `Unreachable` error whose code says why, and no error names the directory,
 * a path or the token.
 *
 * @module
 */

import { readFileSync, statSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';

import { PORT_FILE, TOKEN_FILE, type Reply } from './protocol';

const unreachable = (code: string): Reply => ({
  status: 0,
  body: { ok: false, error: { name: 'Unreachable', code } },
});

function readPort(dir: string): number | string {
  let text: string;
  try {
    text = readFileSync(join(dir, PORT_FILE), 'utf8').trim();
  } catch {
    return 'no-port-file';
  }
  const n = /^\d{1,5}$/.test(text) ? Number(text) : 0;
  return n >= 1 && n <= 65535 ? n : 'bad-port-file';
}

function readToken(dir: string): { token: string } | string {
  const path = join(dir, TOKEN_FILE);
  try {
    // Another local user must not be able to read or swap it.
    if ((statSync(path).mode & 0o077) !== 0) return 'token-file-mode';
    const token = readFileSync(path, 'utf8').trim();
    return token.length >= 32 ? { token } : 'bad-token-file';
  } catch {
    return 'no-token-file';
  }
}

export function callDaemon(
  dir: string,
  role: string,
  verb: string,
  args: Record<string, unknown>,
  timeoutMs = 1_000_000,
): Promise<Reply> {
  const port = readPort(dir);
  if (typeof port === 'string') return Promise.resolve(unreachable(port));
  const token = readToken(dir);
  if (typeof token === 'string') return Promise.resolve(unreachable(token));
  const payload = JSON.stringify({ verb, args });
  return new Promise((resolve) => {
    let settled = false;
    const settle = (r: Reply): void => {
      if (!settled) {
        settled = true;
        resolve(r);
      }
    };
    const req = request(
      {
        host: '127.0.0.1',
        port,
        method: 'POST',
        path: '/ctl',
        // One connection per call, as one command line process makes one call. A pooled socket
        // left idle past the server's keep-alive is closed under the next call that reuses it.
        agent: false,
        headers: {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(payload),
          'x-vt-token': token.token,
          'x-vt-role': role,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('error', () => settle(unreachable('response')));
        res.on('end', () => {
          try {
            const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Reply['body'];
            if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
              throw new Error('shape');
            settle({ status: res.statusCode ?? 0, body: parsed });
          } catch {
            settle({
              status: res.statusCode ?? 0,
              body: { ok: false, error: { name: 'BadResponse' } },
            });
          }
        });
      },
    );
    req.setTimeout(timeoutMs, () => {
      req.destroy();
      settle({ status: 0, body: { ok: false, error: { name: 'Timeout' } } });
    });
    req.on('error', (e: NodeJS.ErrnoException) => settle(unreachable(String(e.code ?? 'connect'))));
    req.end(payload);
  });
}
