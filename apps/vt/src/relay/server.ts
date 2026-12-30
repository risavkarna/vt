/**
 * The loopback relay: the courier hub vt's daemons meet at when they run as separate processes.
 *
 * A party says hello with its peer id and is online until its connection closes. The relay forwards
 * a `send` to the party named if it is online and reports `delivered` once that party acknowledges
 * it, or `unreachable` if it is not online, goes offline first, or does not answer within `ACK_MS`.
 * A `deposit` goes into the named party's mailbox, kept by the same rule as the in-process hub's
 * (`Mailboxes`); `collect` streams the mailbox to its party and deletes it.
 *
 * Messages, one JSON object a line:
 *
 * - party to relay: `{hello}`, then `{rid, op: 'send', to, record}`, `{rid, op: 'deposit', to, record}`,
 *   `{rid, op: 'collect'}`, `{rid, op: 'reachable', party}`, `{ack}` for each arrival, and last
 *   `{rid, op: 'leave'}`;
 * - relay to party: `{welcome, addrs}` or `{refused: 'party-online'}`, then `{arrive, record}`,
 *   `{rid, sent}`, `{rid, deposited}`, `{rid, item}` per collected record then `{rid, done}`,
 *   `{rid, reachable}`, and `{rid, left}`.
 *
 * A party is offline once the relay has answered its `leave`, so it may join again at once.
 *
 * Anything else closes the connection: a well-behaved party never sends it. The relay listens on
 * 127.0.0.1 only and is a test courier; the default courier is iroh with CouchDB mailboxes
 * (ADR-0010 §2).
 *
 * @module
 */

import { createServer, type Server, type Socket } from 'node:net';

import { Mailboxes, PARTY, wire, type Sent } from '../boxes/courier';
import { isMessage, lines, relayMultiaddr, say, type RelayAddress } from './wire';

/** How long the relay waits for a party to acknowledge an arrival. */
export const ACK_MS = 10_000;

interface Awaiting {
  readonly sender: Socket;
  readonly rid: number;
  readonly to: Socket;
  readonly timer: NodeJS.Timeout;
}

export interface Relay {
  readonly server: Server;
  readonly address: RelayAddress;
  /** Closes every party's connection and stops listening. */
  readonly stop: () => Promise<void>;
}

/** `delayMs` holds each record and each answer to a send that long, as a network would (a bench). */
export function startRelay(relayId: string, port: number, delayMs = 0): Promise<Relay> {
  const sockets = new Set<Socket>();
  const online = new Map<string, Socket>();
  const mailboxes = new Mailboxes();
  const awaiting = new Map<number, Awaiting>();
  let nextArrival = 1;
  // Equal waits end in the order they began, so a delay keeps the order of messages.
  const later = (f: () => void): void => {
    if (delayMs > 0) setTimeout(f, delayMs);
    else f();
  };

  const settle = (k: number, sent: Sent): void => {
    const a = awaiting.get(k);
    if (!a) return;
    awaiting.delete(k);
    clearTimeout(a.timer);
    later(() => say(a.sender, { rid: a.rid, sent }));
  };

  const server = createServer((socket) => {
    let party: string | null = null;
    let left = false;
    sockets.add(socket);
    const drop = (): void => void socket.destroy();
    socket.on('error', drop);
    socket.on('close', () => {
      sockets.delete(socket);
      if (party !== null && online.get(party) === socket) online.delete(party);
      for (const [k, a] of awaiting) {
        if (a.to === socket) settle(k, 'unreachable');
        else if (a.sender === socket) {
          clearTimeout(a.timer);
          awaiting.delete(k);
        }
      }
    });
    lines(socket, (msg) => {
      if (!isMessage(msg)) return drop();
      if (party === null) {
        const hello = msg.hello;
        if (typeof hello !== 'string' || !PARTY.test(hello)) return drop();
        if (online.has(hello)) {
          say(socket, { refused: 'party-online' });
          return void socket.end();
        }
        party = hello;
        online.set(party, socket);
        const at = server.address();
        const p = typeof at === 'object' && at ? at.port : port;
        const addr = `${relayMultiaddr({ host: '127.0.0.1', port: p, relayId })}/p2p-circuit/p2p/${party}`;
        return say(socket, { welcome: relayId, addrs: [addr] });
      }
      if ('ack' in msg) {
        const k = msg.ack;
        if (typeof k === 'number' && awaiting.get(k)?.to === socket) settle(k, 'delivered');
        return;
      }
      const rid = msg.rid;
      if (left || typeof rid !== 'number' || !Number.isSafeInteger(rid)) return drop();
      switch (msg.op) {
        case 'send':
        case 'deposit': {
          const to = msg.to;
          if (typeof to !== 'string' || !PARTY.test(to)) return drop();
          const json = wire(msg.record);
          if (json === 'bad-record' || json === 'too-large') return drop();
          if (msg.op === 'deposit')
            return say(socket, { rid, deposited: mailboxes.deposit(to, json) });
          const there = online.get(to);
          if (!there) return say(socket, { rid, sent: 'unreachable' });
          const k = nextArrival++;
          const timer = setTimeout(() => settle(k, 'unreachable'), ACK_MS);
          timer.unref();
          awaiting.set(k, { sender: socket, rid, to: there, timer });
          // The sender's party, as its hello named it: the receiver's hint of who pushed.
          const line = `{"arrive":${k},"from":${JSON.stringify(party)},"record":${json}}\n`;
          return later(() => void (there.destroyed || there.write(line)));
        }
        case 'collect': {
          const held = mailboxes.collect(party);
          for (const json of held) socket.write(`{"rid":${rid},"item":${json}}\n`);
          return say(socket, { rid, done: held.length });
        }
        case 'leave': {
          left = true;
          if (online.get(party) === socket) online.delete(party);
          return say(socket, { rid, left: true });
        }
        case 'reachable': {
          const other = msg.party;
          if (typeof other !== 'string' || !PARTY.test(other)) return drop();
          return say(socket, { rid, reachable: online.has(other) });
        }
        default:
          return drop();
      }
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      const at = server.address();
      if (typeof at !== 'object' || at === null) return reject(new Error('relay: no address'));
      const stop = (): Promise<void> =>
        new Promise((done) => {
          server.close(() => done());
          for (const s of sockets) s.destroy();
        });
      resolve({ server, address: { host: '127.0.0.1', port: at.port, relayId }, stop });
    });
  });
}
