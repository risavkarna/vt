/**
 * What the loopback relay and its parties share: the relay's address and the line framing.
 *
 * vt's daemons are separate processes that meet through a relay on 127.0.0.1, as upstream's do. The
 * relay is a courier box (ADR-0010, amendment of 2026-12-11): `server.ts` is the relay, `client.ts`
 * is a party's courier through it. Both speak newline-delimited JSON, one message a line.
 *
 * The relay's address is a multiaddr of the shape `/ip4/127.0.0.1/tcp/<port>/p2p/<relay id>`, in a
 * `relay.env` file holding one `RELAY_MULTIADDR=` line, as upstream's is.
 *
 * @module
 */

import { statSync, readFileSync } from 'node:fs';
import type { Socket } from 'node:net';

import { MAX_RECORD_BYTES } from '../boxes/courier';

export interface RelayAddress {
  readonly host: string;
  readonly port: number;
  readonly relayId: string;
}

const MULTIADDR = /^\/ip4\/(127\.0\.0\.1)\/tcp\/(\d{1,5})(?:\/ws)?\/p2p\/([A-Za-z0-9]{8,128})$/;

export const relayMultiaddr = (a: RelayAddress): string =>
  `/ip4/${a.host}/tcp/${a.port}/p2p/${a.relayId}`;

/** Why a `relay.env` file is refused, or its address. Loopback only; the file must be 0600. */
export function readRelayEnv(path: string): RelayAddress | { readonly refused: string } {
  let text: string;
  try {
    if ((statSync(path).mode & 0o077) !== 0) return { refused: 'relay-env-mode' };
    text = readFileSync(path, 'utf8');
  } catch {
    return { refused: 'relay-env' };
  }
  const line = text.split('\n').find((l) => l.startsWith('RELAY_MULTIADDR='));
  const m = MULTIADDR.exec(line?.slice('RELAY_MULTIADDR='.length).trim() ?? '');
  if (!m) return { refused: 'relay-env' };
  const port = Number(m[2]);
  if (port < 1 || port > 65535) return { refused: 'relay-env' };
  return { host: m[1] as string, port, relayId: m[3] as string };
}

/** The longest line either side reads: one record and its framing. A longer one closes the socket. */
export const MAX_LINE = MAX_RECORD_BYTES + 4096;

/** Calls `on` with each JSON line read from the socket; a line that is not JSON closes it. */
export function lines(socket: Socket, on: (msg: unknown) => void): void {
  let buf = '';
  socket.setEncoding('utf8');
  socket.on('data', (chunk: string) => {
    buf += chunk;
    let i: number;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (line.length > MAX_LINE) return void socket.destroy();
      try {
        on(JSON.parse(line));
      } catch {
        socket.destroy();
        return;
      }
      if (socket.destroyed) return;
    }
    if (buf.length > MAX_LINE) socket.destroy();
  });
}

/** Writes one message, if the socket still takes writes. */
export function say(socket: Socket, msg: object): void {
  if (!socket.destroyed && socket.writable) socket.write(`${JSON.stringify(msg)}\n`);
}

/** A plain object, as every message is. */
export const isMessage = (x: unknown): x is Record<string, unknown> =>
  typeof x === 'object' && x !== null && !Array.isArray(x);
