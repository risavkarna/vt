/**
 * A peer's link to its relay, and the loopback relay vt's daemons meet through.
 *
 * Founder call V1 (ADR-0000) is open; vt takes the recommended option: no network transport until
 * the laws hold. Upstream's daemons are separate processes that meet through a loopback relay, so
 * vt's do the same through a relay that listens on 127.0.0.1 only and speaks newline-delimited JSON.
 * It is the in-process transport with a socket in front of it, and swapping it for CoSys's peer
 * stack later is a handler swap that keeps every view (ADR-0007 §5).
 *
 * The relay's address is a multiaddr of the shape `/ip4/127.0.0.1/tcp/<port>/p2p/<relay id>`, in a
 * `relay.env` file holding one `RELAY_MULTIADDR=` line, as upstream's is.
 *
 * @module
 */

import { statSync, readFileSync } from 'node:fs';
import { createConnection, createServer, type Server, type Socket } from 'node:net';

export interface LinkStatus {
  /** The link to the relay is up. */
  readonly viaRelay: boolean;
  /** Addresses at which other peers reach this one through the relay. */
  readonly relayAddrs: number;
  /** Addresses that bypass the relay. Always 0: a vt peer is never reached directly. */
  readonly directAddrs: number;
  /** Open connections to the relay. */
  readonly connections: number;
}

export interface Link {
  readonly peerId: string;
  status(): LinkStatus;
  close(): Promise<void>;
}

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

/** Dials the relay and says hello. Resolves once the relay welcomes the peer, or refuses. */
export function dialRelay(address: RelayAddress, peerId: string, timeoutMs: number): Promise<Link> {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: address.host, port: address.port });
    let addrs: string[] = [];
    let up = false;
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('relay-timeout'));
    }, timeoutMs);
    socket.on('error', (e) => {
      clearTimeout(timer);
      if (!up) reject(e);
    });
    socket.on('close', () => {
      up = false;
    });
    lines(socket, (msg) => {
      if (up || typeof msg !== 'object' || msg === null) return;
      const m = msg as { welcome?: unknown; addrs?: unknown };
      if (m.welcome !== address.relayId || !Array.isArray(m.addrs)) return;
      clearTimeout(timer);
      up = true;
      addrs = m.addrs.filter((a): a is string => typeof a === 'string');
      resolve({
        peerId,
        status: () => ({
          viaRelay: up,
          relayAddrs: up ? addrs.length : 0,
          directAddrs: 0,
          connections: up ? 1 : 0,
        }),
        close: () =>
          new Promise<void>((done) => {
            up = false;
            socket.end(() => done());
          }),
      });
    });
    socket.write(`${JSON.stringify({ hello: peerId })}\n`);
  });
}

/** A link for a peer that has no relay: never up. The in-process tests use it. */
export const unlinked = (peerId: string): Link => ({
  peerId,
  status: () => ({ viaRelay: false, relayAddrs: 0, directAddrs: 0, connections: 0 }),
  close: async () => {},
});

/** The relay: welcomes each peer with the one address it is reached at through the relay. */
export function startRelay(
  relayId: string,
  port: number,
): Promise<{ server: Server; address: RelayAddress }> {
  const server = createServer((socket) => {
    lines(socket, (msg) => {
      const hello = (msg as { hello?: unknown } | null)?.hello;
      if (typeof hello !== 'string' || !/^[A-Za-z0-9]{8,128}$/.test(hello))
        return void socket.destroy();
      const at = server.address();
      const p = typeof at === 'object' && at ? at.port : port;
      const addr = `${relayMultiaddr({ host: '127.0.0.1', port: p, relayId })}/p2p-circuit/p2p/${hello}`;
      socket.write(`${JSON.stringify({ welcome: relayId, addrs: [addr] })}\n`);
    });
    socket.on('error', () => socket.destroy());
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      const at = server.address();
      if (typeof at !== 'object' || at === null) return reject(new Error('relay: no address'));
      resolve({ server, address: { host: '127.0.0.1', port: at.port, relayId } });
    });
  });
}

/** Calls `on` with each JSON line read from the socket; a line that is not JSON closes it. */
function lines(socket: Socket, on: (msg: unknown) => void): void {
  let buf = '';
  socket.setEncoding('utf8');
  socket.on('data', (chunk: string) => {
    buf += chunk;
    if (buf.length > 65536) return void socket.destroy();
    let i: number;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      try {
        on(JSON.parse(line));
      } catch {
        socket.destroy();
        return;
      }
    }
  });
}
