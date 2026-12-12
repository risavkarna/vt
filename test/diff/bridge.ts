/**
 * A fake REST registration bridge for the differential runner, in upstream's wire protocol
 * (`vote-engine` `RestRegistrationTransport` and `workflows` `registration-bridge.ts`, read at
 * a8b3835). Upstream refuses a private or local bridge host, so a script names a bridge by an
 * `.example` name and each daemon, on both sides, sends it here through `bridge-shim.mjs`.
 *
 * Bridges by path: `/empty` stages nothing and has no notices; `/broken` answers every call 500;
 * any other path answers 404.
 *
 * @module
 */

import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';

/** The bridges' public base, as a script names it. */
export const BRIDGE = 'https://bridge.vt-diff.example';
export const SHIM = fileURLToPath(new URL('./bridge-shim.mjs', import.meta.url));

const server = createServer((req, res) => {
  const path = req.url ?? '';
  res.setHeader('Content-Type', 'application/json');
  if (path.startsWith('/empty/staged-requests')) res.end(JSON.stringify({ staged: [] }));
  else if (path.startsWith('/empty/registration-decisions'))
    res.end(JSON.stringify({ notices: [] }));
  else {
    res.statusCode = path.startsWith('/broken/') ? 500 : 404;
    res.end('{}');
  }
});

/** Serves the bridges on loopback for this process's daemons; idempotent. */
let started: Promise<string> | undefined;
export function serveBridge(): Promise<string> {
  started ??= new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      server.unref();
      resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    });
  });
  return started;
}

/**
 * Sends this process's own calls to an `.example` host to the fake bridges, as the shim does in a
 * daemon process: for a test whose daemons run in process. Returns the undo.
 */
export async function routeBridgeHere(): Promise<() => void> {
  const target = await serveBridge();
  const real = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(href);
    return url.hostname.endsWith('.example')
      ? real(`${target}${url.pathname}${url.search}`, init)
      : real(input, init);
  };
  return () => {
    globalThis.fetch = real;
  };
}
