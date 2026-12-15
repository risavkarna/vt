/**
 * The courier box conformance suite (ADR-0010 §4): every courier passes it before it is wired in.
 * Today that is the in-process hub, the loopback relay, and the loopback relay with CouchDB
 * mailboxes (against a CouchDB double, and a real server when `VT_COUCHDB_URL` is set), and iroh
 * with CouchDB mailboxes when tda's piroh-node addon is built. The bridge courier (track 7) joins
 * `NETWORKS` when it lands.
 *
 * Its last test drives seeded scripts of sends, deposits and collections while parties go offline
 * and come back, and checks each party ends holding what a reference model says it should. Every
 * courier that passes it ends with the same holdings for the same script; K2 is kept there for the
 * in-process hub and the libp2p bridge courier among the others in `NETWORKS`.
 */

import { gen, type Gen, type Rec } from '@cosys/meta';
import { describe, expect, test } from 'vitest';

import {
  COURIER_OPS,
  CourierError,
  MAILBOX_BYTES,
  MAX_RECORD_BYTES,
  Mailboxes,
  MemoryHub,
  type Arrival,
  type CourierBox,
} from '../../src/boxes/courier';
import { CouchMailboxes, PREFIX, withMailboxes } from '../../src/boxes/couch-mailbox';
import { MemoryDirectory, joinIroh, loadIroh } from '../../src/boxes/iroh-courier';
import { joinLibp2p } from '../../src/bridge/libp2p-courier';
import { dialRelay } from '../../src/relay/client';
import { startRelay } from '../../src/relay/server';
import { startCouchDouble } from '../support/couch-double';
import { forAllAsync, keeps } from '../support/law';

type Body = { readonly n: number; readonly pad?: string };

interface Network {
  join(party: string, onArrival: Arrival<Body>): Promise<CourierBox<Body>>;
  stop(): Promise<void>;
}

/** tda's piroh-node addon, when it is built (`npm run iroh:addon`) or `VT_IROH_ADDON` names one. */
const IROH = loadIroh(process.env);

const NETWORKS: readonly (readonly [string, () => Promise<Network>])[] = [
  [
    'in-process hub',
    async () => {
      const hub = new MemoryHub<Body>();
      return { join: async (party, on) => hub.join(party, on), stop: async () => {} };
    },
  ],
  [
    'loopback relay',
    async () => {
      const relay = await startRelay('suiterelay00000000', 0);
      return {
        join: (party, on) => dialRelay<Body>(relay.address, party, on, 5000),
        stop: relay.stop,
      };
    },
  ],
  [
    'loopback relay with CouchDB mailboxes',
    async () => {
      const relay = await startRelay('suiterelay00000001', 0);
      const couch = await startCouchDouble();
      const store = new CouchMailboxes(couch.url);
      return {
        join: async (party, on) =>
          withMailboxes(await dialRelay<Body>(relay.address, party, on, 5000), store),
        stop: async () => {
          await relay.stop();
          await couch.stop();
        },
      };
    },
  ],
  ...(IROH
    ? [
        [
          'iroh with CouchDB mailboxes',
          async (): Promise<Network> => {
            const directory = new MemoryDirectory();
            const couch = await startCouchDouble();
            const store = new CouchMailboxes(couch.url);
            return {
              join: async (party, on) =>
                withMailboxes(await joinIroh<Body>(IROH, directory, party, on), store),
              stop: couch.stop,
            };
          },
        ] as const,
      ]
    : []),
  [
    'libp2p through Optimystic (bridge)',
    async () => {
      const directory = new MemoryDirectory();
      const mailboxes = new Mailboxes();
      return {
        join: (party, on) => joinLibp2p<Body>(directory, 'vt-suite', party, on, mailboxes),
        stop: async () => {},
      };
    },
  ],
  ...(process.env['VT_COUCHDB_URL']
    ? [
        [
          'loopback relay with a real CouchDB',
          async (): Promise<Network> => {
            const url = process.env['VT_COUCHDB_URL'] as string;
            await emptyCouch(url);
            const relay = await startRelay('suiterelay00000002', 0);
            const store = new CouchMailboxes(url);
            return {
              join: async (party, on) =>
                withMailboxes(await dialRelay<Body>(relay.address, party, on, 5000), store),
              stop: relay.stop,
            };
          },
        ] as const,
      ]
    : []),
];

/** Drops every mailbox database on a real server, so each test starts empty. */
async function emptyCouch(url: string): Promise<void> {
  const u = new URL(url);
  const auth = `Basic ${Buffer.from(`${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`).toString('base64')}`;
  u.username = '';
  u.password = '';
  const base = u.toString().replace(/\/$/, '');
  const all = (await (
    await fetch(`${base}/_all_dbs`, { headers: { authorization: auth } })
  ).json()) as string[];
  for (const db of all.filter((n) => n.startsWith(PREFIX)))
    await fetch(`${base}/${db}`, { method: 'DELETE', headers: { authorization: auth } });
}

const PARTIES = ['partyAAAA0001', 'partyBBBB0002', 'partyCCCC0003'] as const;
const [A, B] = PARTIES;

const rec = (id: string, n = 0, stamp = 1): Rec<Body> => ({
  id,
  concept: 'vote@1',
  author: 'k1',
  stamp,
  entity: 'e1',
  refs: [],
  body: { n },
});

const key = (r: Rec): string => JSON.stringify(r);

/** A party that keeps what arrives. */
function holder(): { held: Rec<Body>[]; on: Arrival<Body> } {
  const held: Rec<Body>[] = [];
  return { held, on: (r) => void held.push(r) };
}

/** Every function a courier offers, own or inherited. */
function operations(box: object): string[] {
  const names = new Set<string>();
  for (let o: object | null = box; o && o !== Object.prototype; o = Object.getPrototypeOf(o))
    for (const k of Object.getOwnPropertyNames(o))
      if (k !== 'constructor' && typeof (box as Record<string, unknown>)[k] === 'function')
        names.add(k);
  return [...names].sort();
}

async function fault(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return 'none';
  } catch (e) {
    return e instanceof CourierError ? e.reason : `other: ${String(e)}`;
  }
}

for (const [name, start] of NETWORKS) {
  describe(`courier box: ${name}`, () => {
    /** Runs `body` on a fresh network, and stops it whatever happens. */
    const on = (title: string, body: (net: Network) => Promise<void>): void =>
      void test(title, async () => {
        const net = await start();
        try {
          await body(net);
        } finally {
          await net.stop();
        }
      });

    on('offers the courier operations and no others', async (net) => {
      const a = await net.join(A, () => {});
      expect(operations(a)).toEqual([...COURIER_OPS].sort());
      expect(a.party).toBe(A);
      await a.close();
    });

    on('send hands the record to an online party before it reports delivered', async (net) => {
      const b = holder();
      const slow: Arrival<Body> = async (r) => {
        await new Promise((done) => setTimeout(done, 20));
        b.on(r);
      };
      const a = await net.join(A, () => {});
      const bb = await net.join(B, slow);
      expect(await a.send(B, rec('r1', 1))).toBe('delivered');
      expect(b.held).toEqual([rec('r1', 1)]);
      expect(await a.send(A, rec('r2'))).toBe('delivered');
      await a.close();
      await bb.close();
    });

    on('a receiver that throws still received: send reports delivered', async (net) => {
      const a = await net.join(A, () => {});
      const b = await net.join(B, () => {
        throw new Error('not mine');
      });
      expect(await a.send(B, rec('r1'))).toBe('delivered');
      await a.close();
      await b.close();
    });

    on('send to a party that is not online is unreachable, and nothing is kept', async (net) => {
      const a = await net.join(A, () => {});
      expect(await a.send(B, rec('r1'))).toBe('unreachable');
      const b = holder();
      const bb = await net.join(B, b.on);
      expect(await bb.collect()).toEqual([]);
      expect(b.held).toEqual([]);
      await bb.close();
      expect(await a.send(B, rec('r2'))).toBe('unreachable');
      await a.close();
    });

    on('a deposit waits in the mailbox; collect empties it, in canonical order', async (net) => {
      const a = await net.join(A, () => {});
      expect(await a.deposit(B, rec('r2', 0, 5))).toBe('deposited');
      expect(await a.deposit(B, rec('r1', 0, 5))).toBe('deposited');
      expect(await a.deposit(B, rec('r3', 0, 2))).toBe('deposited');
      expect(await a.deposit(B, rec('r3', 0, 2))).toBe('deposited');
      const b = await net.join(B, () => {});
      expect(await b.collect()).toEqual([rec('r3', 0, 2), rec('r1', 0, 5), rec('r2', 0, 5)]);
      expect(await b.collect()).toEqual([]);
      // A deposit reaches a party that is online too, and only that party.
      expect(await a.deposit(B, rec('r4'))).toBe('deposited');
      expect(await a.collect()).toEqual([]);
      expect(await b.collect()).toEqual([rec('r4')]);
      await a.close();
      await b.close();
    });

    on('two different records that claim one id are both carried', async (net) => {
      const a = await net.join(A, () => {});
      await a.deposit(B, rec('r1', 1));
      await a.deposit(B, rec('r1', 2));
      const b = await net.join(B, () => {});
      expect(await b.collect()).toEqual([rec('r1', 1), rec('r1', 2)]);
      await a.close();
      await b.close();
    });

    on('reachable follows a party joining, closing and joining again', async (net) => {
      const a = await net.join(A, () => {});
      expect(await a.reachable(B)).toBe(false);
      const b = await net.join(B, () => {});
      expect(await a.reachable(B)).toBe(true);
      expect(await a.reachable(A)).toBe(true);
      await b.close();
      expect(await a.reachable(B)).toBe(false);
      const b2 = await net.join(B, () => {});
      expect(await a.reachable(B)).toBe(true);
      await b2.close();
      await a.close();
    });

    on('a party is online once at a time', async (net) => {
      const a = await net.join(A, () => {});
      expect(await fault(net.join(A, () => {}))).toBe('party-online');
      expect(await a.reachable(A)).toBe(true);
      await a.close();
    });

    on('a closed courier refuses every call', async (net) => {
      const a = await net.join(A, () => {});
      await a.close();
      await a.close();
      expect(await fault(a.send(B, rec('r1')))).toBe('closed');
      expect(await fault(a.deposit(B, rec('r1')))).toBe('closed');
      expect(await fault(a.collect())).toBe('closed');
      expect(await fault(a.reachable(B))).toBe('closed');
      expect(a.status().viaRelay).toBe(false);
    });

    on('a bad party, a bad record or one too large is refused before it moves', async (net) => {
      const a = await net.join(A, () => {});
      const b = holder();
      const bb = await net.join(B, b.on);
      expect(await fault(a.send('short', rec('r1')))).toBe('bad-party');
      expect(await fault(a.deposit('has space00', rec('r1')))).toBe('bad-party');
      expect(await fault(a.reachable('../etc0000'))).toBe('bad-party');
      const bad = { ...rec('r1'), stamp: 'soon' } as unknown as Rec<Body>;
      expect(await fault(a.send(B, bad))).toBe('bad-record');
      const big = { ...rec('r2'), body: { n: 0, pad: 'x'.repeat(MAX_RECORD_BYTES) } };
      expect(await fault(a.send(B, big))).toBe('too-large');
      expect(await fault(a.deposit(B, big))).toBe('too-large');
      expect(await fault(net.join('no', () => {}))).toBe('bad-party');
      expect(b.held).toEqual([]);
      expect(await bb.collect()).toEqual([]);
      await a.close();
      await bb.close();
    });

    on('a mailbox past its size refuses deposits until it is collected', async (net) => {
      const a = await net.join(A, () => {});
      const pad = 'x'.repeat(MAX_RECORD_BYTES - 200);
      const fits = Math.floor(MAILBOX_BYTES / (MAX_RECORD_BYTES - 200 + 120));
      let deposited = 0;
      let refused = false;
      for (let i = 0; i < fits + 2 && !refused; i++) {
        const got = await a.deposit(B, { ...rec(`r${i}`), body: { n: i, pad } });
        if (got === 'deposited') deposited++;
        else refused = true;
      }
      expect(refused).toBe(true);
      expect(deposited).toBeGreaterThan(fits - 2);
      const b = await net.join(B, () => {});
      expect((await b.collect()).length).toBe(deposited);
      expect(await a.deposit(B, rec('again'))).toBe('deposited');
      await a.close();
      await b.close();
    });

    keeps('K2', `delivery over ${name}: over any pattern of going offline, each party ends holding what the model says`, async () => {
      type Step =
        | {
            readonly op: 'send' | 'deposit';
            readonly from: number;
            readonly to: number;
            readonly r: Rec<Body>;
          }
        | { readonly op: 'collect' | 'leave' | 'come'; readonly from: number };
      let nextId = 0;
      const step: Gen<Step> = (r) => {
        const op = gen.pick([
          'send',
          'send',
          'deposit',
          'deposit',
          'collect',
          'leave',
          'come',
        ] as const)(r);
        const from = gen.int(0, 2)(r);
        if (op === 'send' || op === 'deposit')
          return {
            op,
            from,
            to: gen.int(0, 2)(r),
            r: rec(`r${nextId++}`, gen.int(0, 9)(r), gen.int(0, 5)(r)),
          };
        return { op, from };
      };
      await forAllAsync(
        `delivery over ${name}`,
        gen.array(step, 30),
        async (steps) => {
          const net = await start();
          try {
            // The courier's side: who holds what, by what arrived and what was collected.
            const got = PARTIES.map(() => new Set<string>());
            const open: (CourierBox<Body> | null)[] = [];
            const join = async (i: number): Promise<CourierBox<Body>> =>
              net.join(PARTIES[i] as string, (r) => void got[i]?.add(key(r)));
            for (let i = 0; i < PARTIES.length; i++) open.push(await join(i));
            // The model's side.
            const want = PARTIES.map(() => new Set<string>());
            const mailbox = PARTIES.map(() => new Set<string>());
            for (const s of steps) {
              const me = open[s.from];
              switch (s.op) {
                case 'send': {
                  if (!me) break;
                  const sent = await me.send(PARTIES[s.to] as string, s.r);
                  const there = open[s.to] !== null;
                  if (sent !== (there ? 'delivered' : 'unreachable')) return false;
                  if (there) want[s.to]?.add(key(s.r));
                  break;
                }
                case 'deposit':
                  if (!me) break;
                  if ((await me.deposit(PARTIES[s.to] as string, s.r)) !== 'deposited')
                    return false;
                  mailbox[s.to]?.add(key(s.r));
                  break;
                case 'collect': {
                  if (!me) break;
                  const came = (await me.collect()).map(key);
                  if (came.sort().join() !== [...(mailbox[s.from] ?? [])].sort().join())
                    return false;
                  for (const k of came) got[s.from]?.add(k);
                  for (const k of mailbox[s.from] ?? []) want[s.from]?.add(k);
                  mailbox[s.from]?.clear();
                  break;
                }
                case 'leave':
                  if (!me) break;
                  await me.close();
                  open[s.from] = null;
                  break;
                case 'come':
                  if (me) break;
                  open[s.from] = await join(s.from);
                  break;
              }
            }
            // Everyone comes back and collects.
            for (let i = 0; i < PARTIES.length; i++) {
              const box = open[i] ?? (open[i] = await join(i));
              for (const r of await box.collect()) got[i]?.add(key(r));
              for (const k of mailbox[i] ?? []) want[i]?.add(k);
            }
            for (const box of open) await box?.close();
            return PARTIES.every(
              (_, i) => [...(got[i] ?? [])].sort().join() === [...(want[i] ?? [])].sort().join(),
            );
          } finally {
            await net.stop();
          }
        },
        { seed: 11, runs: name === 'in-process hub' ? 150 : name.includes('bridge') ? 10 : 25 },
      );
    });
  });
}
