/**
 * The loopback relay's wire protocol, spoken over a raw socket (`src/relay/server.ts`): what the
 * courier suite cannot see through the box, because the client never sends it out of protocol.
 */

import { createConnection, type Socket } from 'node:net';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { startRelay, type Relay } from '../../src/relay/server';

let relay: Relay;
beforeAll(async () => {
  relay = await startRelay('protocolrelay00000', 0);
});
afterAll(() => relay.stop());

/** A raw connection: write a message, read the next one, see whether the relay closed it. */
function raw(): Promise<{
  say: (msg: unknown) => void;
  next: () => Promise<Record<string, unknown> | 'closed'>;
  socket: Socket;
}> {
  return new Promise((resolve) => {
    const socket = createConnection({ host: '127.0.0.1', port: relay.address.port }, () =>
      resolve({ say, next, socket }),
    );
    const queue: (Record<string, unknown> | 'closed')[] = [];
    const waiting: ((m: Record<string, unknown> | 'closed') => void)[] = [];
    const push = (m: Record<string, unknown> | 'closed'): void => {
      const w = waiting.shift();
      if (w) w(m);
      else queue.push(m);
    };
    let buf = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      buf += chunk;
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) {
        push(JSON.parse(buf.slice(0, i)) as Record<string, unknown>);
        buf = buf.slice(i + 1);
      }
    });
    socket.on('close', () => push('closed'));
    socket.on('error', () => {});
    const say = (msg: unknown): void => void socket.write(`${JSON.stringify(msg)}\n`);
    const next = (): Promise<Record<string, unknown> | 'closed'> =>
      new Promise((r) => {
        const m = queue.shift();
        if (m !== undefined) r(m);
        else waiting.push(r);
      });
  });
}

describe('the loopback relay protocol', () => {
  test('hello is welcomed with the address the party is reached at', async () => {
    const p = await raw();
    p.say({ hello: 'partyAAAA0001' });
    const m = await p.next();
    expect(m).toMatchObject({ welcome: 'protocolrelay00000' });
    expect((m as { addrs: string[] }).addrs[0]).toMatch(/\/p2p-circuit\/p2p\/partyAAAA0001$/);
    p.socket.destroy();
  });

  test('a party is offline once its leave is answered, before its socket closes', async () => {
    const p = await raw();
    p.say({ hello: 'partyBBBB0002' });
    await p.next();
    const q = await raw();
    q.say({ hello: 'partyCCCC0003' });
    await q.next();
    q.say({ rid: 1, op: 'reachable', party: 'partyBBBB0002' });
    expect(await q.next()).toEqual({ rid: 1, reachable: true });
    p.say({ rid: 1, op: 'leave' });
    expect(await p.next()).toEqual({ rid: 1, left: true });
    q.say({ rid: 2, op: 'reachable', party: 'partyBBBB0002' });
    expect(await q.next()).toEqual({ rid: 2, reachable: false });
    // After leave, only an acknowledgement may follow; anything else closes the connection.
    p.say({ rid: 2, op: 'collect' });
    expect(await p.next()).toBe('closed');
    q.socket.destroy();
  });

  test('a second hello for a party that is online is refused', async () => {
    const p = await raw();
    p.say({ hello: 'partyDDDD0004' });
    await p.next();
    const q = await raw();
    q.say({ hello: 'partyDDDD0004' });
    expect(await q.next()).toEqual({ refused: 'party-online' });
    expect(await q.next()).toBe('closed');
    p.socket.destroy();
  });

  test.each([
    ['a request before hello', { rid: 1, op: 'collect' }],
    ['a hello with a bad party', { hello: '../x' }],
    ['a line that is not an object', [1, 2]],
  ])('%s closes the connection', async (_, msg) => {
    const p = await raw();
    p.say(msg);
    expect(await p.next()).toBe('closed');
  });

  test.each([
    ['an unknown op', { rid: 1, op: 'update' }],
    ['a send with a bad record', { rid: 1, op: 'send', to: 'partyAAAA0001', record: { id: 1 } }],
    ['a deposit to a bad party', { rid: 1, op: 'deposit', to: 'x', record: {} }],
    ['a request with no id', { op: 'collect' }],
  ])('after hello, %s closes the connection', async (_, msg) => {
    const p = await raw();
    p.say({ hello: 'partyEEEE0005' });
    await p.next();
    p.say(msg);
    expect(await p.next()).toBe('closed');
  });
});
