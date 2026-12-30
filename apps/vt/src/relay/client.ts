/**
 * A party's courier box through the loopback relay (`server.ts`): `dialRelay` says hello and
 * resolves with the courier once the relay welcomes the party.
 *
 * Each request carries an id and its answer names it, so calls may overlap. A record that arrives is
 * handed to `onArrival` and acknowledged once that returns, which is when the sender's `send`
 * reports `delivered`. The courier trusts the relay no further than the in-process hub trusts a
 * caller: what arrives is checked for shape, and a message out of protocol closes the connection.
 *
 * @module
 */

import { createConnection } from 'node:net';

import type { Rec } from '@cosys/meta';

import {
  NotKept,
  CourierError,
  PARTY,
  checked,
  isRec,
  ordered,
  type Arrival,
  type CourierBox,
  type Deposited,
  type Sent,
} from '../boxes/courier';
import { isMessage, lines, say, type RelayAddress } from './wire';

interface Pending {
  readonly resolve: (reply: Record<string, unknown>) => void;
  readonly reject: (e: Error) => void;
  readonly items: Rec[];
}

/** Dials the relay as `party`. Rejects on a timeout, a refusal, or a relay that is not there. */
export function dialRelay<B = unknown>(
  address: RelayAddress,
  party: string,
  onArrival: Arrival<B>,
  timeoutMs: number,
): Promise<CourierBox<B>> {
  if (!PARTY.test(party)) return Promise.reject(new CourierError('bad-party'));
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: address.host, port: address.port });
    const gone = new Promise<void>((done) => socket.once('close', () => done()));
    const pending = new Map<number, Pending>();
    let nextRid = 1;
    let up = false;
    let addrs: string[] = [];

    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('relay-timeout'));
    }, timeoutMs);
    socket.on('error', (e) => {
      clearTimeout(timer);
      if (!up) reject(e);
    });
    socket.on('close', () => {
      clearTimeout(timer);
      if (!up) reject(new Error('relay-closed'));
      up = false;
      for (const p of pending.values()) p.reject(new CourierError('closed'));
      pending.clear();
    });

    const request = (msg: Record<string, unknown>): Promise<Record<string, unknown>> => {
      if (!up) return Promise.reject(new CourierError('closed'));
      const rid = nextRid++;
      return new Promise((res, rej) => {
        pending.set(rid, { resolve: res, reject: rej, items: [] });
        say(socket, { rid, ...msg });
      });
    };
    /** A reply out of protocol: the link is not to be trusted further. */
    const broken = (): never => {
      socket.destroy();
      throw new CourierError('closed');
    };

    const courier: CourierBox<B> = {
      party,
      send: async (to, record) => {
        if (!up) throw new CourierError('closed');
        checked(to, record);
        const { sent } = await request({ op: 'send', to, record });
        return sent === 'delivered' || sent === 'unreachable' ? (sent as Sent) : broken();
      },
      deposit: async (to, record) => {
        if (!up) throw new CourierError('closed');
        checked(to, record);
        const { deposited } = await request({ op: 'deposit', to, record });
        if (deposited === 'deposited') return 'deposited';
        if (isMessage(deposited) && deposited.refused === 'mailbox-full')
          return { refused: 'mailbox-full' } as Deposited;
        return broken();
      },
      collect: async () => {
        const reply = await request({ op: 'collect' });
        const items = reply.items as Rec<B>[] | undefined;
        if (typeof reply.done !== 'number' || !items || items.length !== reply.done)
          return broken();
        return ordered(items);
      },
      reachable: async (other) => {
        if (!up) throw new CourierError('closed');
        if (!PARTY.test(other)) throw new CourierError('bad-party');
        const { reachable } = await request({ op: 'reachable', party: other });
        return typeof reachable === 'boolean' ? reachable : broken();
      },
      status: () => ({
        viaRelay: up,
        relayAddrs: up ? addrs.length : 0,
        directAddrs: 0,
        connections: up ? 1 : 0,
      }),
      close: async () => {
        if (socket.destroyed) return;
        try {
          await request({ op: 'leave' });
        } catch {
          // The link is already down: offline either way.
        }
        up = false;
        socket.end();
        await gone;
      },
    };

    lines(socket, (msg) => {
      if (!isMessage(msg)) return void socket.destroy();
      if (!up) {
        if (msg.refused === 'party-online') {
          clearTimeout(timer);
          socket.destroy();
          return reject(new CourierError('party-online'));
        }
        if (msg.welcome !== address.relayId || !Array.isArray(msg.addrs)) return;
        clearTimeout(timer);
        up = true;
        addrs = msg.addrs.filter((a): a is string => typeof a === 'string');
        return resolve(courier);
      }
      if ('arrive' in msg) {
        const k = msg.arrive;
        if (typeof k !== 'number' || !isRec(msg.record)) return void socket.destroy();
        const record = msg.record as Rec<B>;
        const from = typeof msg.from === 'string' && PARTY.test(msg.from) ? msg.from : undefined;
        void (async () => {
          try {
            await onArrival(record, from);
          } catch (e) {
            // Not kept, so not acknowledged: the relay tells the sender it was not reached.
            if (e instanceof NotKept) return;
            // What this party does with a record is its own business; it arrived.
          }
          say(socket, { ack: k });
        })();
        return;
      }
      const p = typeof msg.rid === 'number' ? pending.get(msg.rid) : undefined;
      if (!p) return void socket.destroy();
      if ('item' in msg) {
        if (!isRec(msg.item)) return void socket.destroy();
        return void p.items.push(msg.item);
      }
      pending.delete(msg.rid as number);
      p.resolve('done' in msg ? { ...msg, items: p.items } : msg);
    });
    say(socket, { hello: party });
  });
}
