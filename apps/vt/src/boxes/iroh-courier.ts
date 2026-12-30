/**
 * The CoSys courier's direct path (ADR-0010 §2, plan task 7.2): iroh, through tda's own `piroh-host`
 * built as a Node addon (`packages/peer-iroh/node`, `npm run iroh:addon`), the same layer the
 * clinic's desktop and command line drive. vt takes no iroh dependency of its own (ADR-0010,
 * amendment of 2026-12-11).
 *
 * - **Each party is one iroh endpoint**, bound when it joins and closed when it leaves. Its iroh key
 *   is fresh per join and is not the party's signing key: records are signed (`signing.ts`), and
 *   the endpoint is only where they travel.
 * - **A directory says where a party listens** (`PeerDirectory`): `announce` on join, `withdraw` on
 *   close, `lookup` to dial. A party already announced is refused (`party-online`), as every courier
 *   refuses a second join. `MemoryDirectory` serves one host and the tests; the network's directory
 *   is the parties' signed records (track 7.5).
 * - **`send` is one stream**: the sender writes the wire form and finishes; the receiver checks it
 *   is a record for this party, hands it to `onArrival`, answers `ok` and finishes. `delivered`
 *   means the `ok` came back. A party that is not in the directory, or that cannot be dialled, is
 *   `unreachable`, and nothing is kept.
 * - **Mailboxes are not iroh's**: `withMailboxes` (`couch-mailbox.ts`) puts CouchDB behind this
 *   courier. On its own it keeps mailboxes in memory, like the hub, so it passes the suite alone.
 *
 * First slice: the stream rides piroh's sync protocol (`tapp/sync/1`), the only one its plain
 * endpoint accepts. vt's own ALPN needs a change in `piroh`, recorded as open in the plan.
 *
 * @module
 */

import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Rec } from '@cosys/meta';

import {
  NotKept,
  CourierError,
  MAX_RECORD_BYTES,
  Mailboxes,
  PARTY,
  checked,
  isRec,
  ordered,
  type Arrival,
  type CourierBox,
  type Sent,
} from './courier';

/** One `iroh_*` command of `piroh-host`, its arguments and answer as JSON. */
export type Invoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;

export const DEFAULT_ADDON = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
  '..',
  'packages',
  'peer-iroh',
  'node',
  'piroh.node',
);

/** The addon `VT_IROH_ADDON` names, or the one `npm run iroh:addon` builds; null when neither is there. */
export function loadIroh(env: Readonly<Record<string, string | undefined>>): Invoke | null {
  const path = env['VT_IROH_ADDON']?.trim() || DEFAULT_ADDON;
  if (!existsSync(path)) return null;
  const addon = createRequire(import.meta.url)(path) as {
    invoke(command: string, args: string): Promise<string>;
  };
  return async <T>(command: string, args: Record<string, unknown> = {}): Promise<T> =>
    JSON.parse(await addon.invoke(command, JSON.stringify(args))) as T;
}

/** Where parties listen, as iroh dial targets (`<endpoint id>/<address>,…`). */
export interface PeerDirectory {
  announce(party: string, target: string): Promise<'ok' | 'party-online'>;
  withdraw(party: string, target: string): Promise<void>;
  lookup(party: string): Promise<string | null>;
}

export class MemoryDirectory implements PeerDirectory {
  private readonly at = new Map<string, string>();
  async announce(party: string, target: string): Promise<'ok' | 'party-online'> {
    if (this.at.has(party)) return 'party-online';
    this.at.set(party, target);
    return 'ok';
  }
  async withdraw(party: string, target: string): Promise<void> {
    if (this.at.get(party) === target) this.at.delete(party);
  }
  async lookup(party: string): Promise<string | null> {
    return this.at.get(party) ?? null;
  }
}

interface Conn {
  readonly handle: number;
}

const OK = 'ok';
const READ = 64 * 1024;

/** Reads a stream to its end, refusing more than `limit` bytes. */
async function readAll(iroh: Invoke, stream: number, limit: number): Promise<string | null> {
  const parts: Buffer[] = [];
  let size = 0;
  for (;;) {
    const got = await iroh<string | null>('iroh_receive', { stream, max: READ });
    if (got === null) return Buffer.concat(parts).toString('utf8');
    const bytes = Buffer.from(got, 'base64');
    size += bytes.length;
    if (size > limit) return null;
    parts.push(bytes);
  }
}

const b64 = (s: string): string => Buffer.from(s, 'utf8').toString('base64');

/** Joins as `party`: binds an endpoint with no relay, announces it, and accepts until closed. */
export async function joinIroh<B = unknown>(
  iroh: Invoke,
  directory: PeerDirectory,
  party: string,
  onArrival: Arrival<B>,
  mailboxes: Mailboxes = new Mailboxes(),
): Promise<CourierBox<B>> {
  if (!PARTY.test(party)) throw new CourierError('bad-party');
  const endpoint = await iroh<number>('iroh_bind', {
    secretKey: [...randomBytes(32)],
    relayUrl: '',
  });
  const id = await iroh<string>('iroh_endpoint_id', { endpoint });
  const addrs = await iroh<string[]>('iroh_bound_addresses', { endpoint });
  const target = `${id}/${addrs.join(',')}`;
  if ((await directory.announce(party, target)) === 'party-online') {
    await iroh('iroh_endpoint_close', { endpoint });
    throw new CourierError('party-online');
  }
  let open = true;
  const live = (): void => {
    if (!open) throw new CourierError('closed');
  };
  const connections = new Set<number>();

  /** One incoming stream: a record for this party, answered once `onArrival` returns. */
  const serve = async (stream: number): Promise<void> => {
    const text = await readAll(iroh, stream, MAX_RECORD_BYTES + 1024);
    let msg: unknown = null;
    try {
      msg = text === null ? null : JSON.parse(text);
    } catch {
      msg = null;
    }
    const m = msg as { to?: unknown; from?: unknown; record?: unknown } | null;
    if (!m || m.to !== party || !isRec(m.record)) {
      await iroh('iroh_stream_close', { stream });
      return;
    }
    try {
      // The sender names itself: a scheduling hint, never a reason to trust the record.
      await onArrival(
        m.record as Rec<B>,
        typeof m.from === 'string' && PARTY.test(m.from) ? m.from : undefined,
      );
    } catch (e) {
      // Not kept, so not answered `ok`: the sender offers it again.
      if (e instanceof NotKept) return void (await iroh('iroh_stream_close', { stream }));
      // What this party does with a record is its own business; it arrived.
    }
    await iroh('iroh_send', { stream, data: b64(OK) });
    await iroh('iroh_finish', { stream });
  };

  const accepting = (async () => {
    while (open) {
      let conn: Conn;
      try {
        conn = await iroh<Conn>('iroh_accept', { endpoint });
      } catch {
        return;
      }
      connections.add(conn.handle);
      void (async () => {
        try {
          for (;;) await serve(await iroh<number>('iroh_accept_bi', { connection: conn.handle }));
        } catch {
          // The sender closed the connection: done with it.
        } finally {
          connections.delete(conn.handle);
          await iroh('iroh_connection_close', { connection: conn.handle }).catch(() => {});
        }
      })();
    }
  })();

  const deliver = async (to: string, json: string): Promise<Sent> => {
    if (to === party) {
      // iroh does not dial its own endpoint: a record to oneself is handed over here.
      try {
        await onArrival(JSON.parse(json) as Rec<B>, party);
      } catch (e) {
        if (e instanceof NotKept) return 'unreachable';
        // It arrived.
      }
      return 'delivered';
    }
    const there = await directory.lookup(to);
    if (there === null) return 'unreachable';
    let conn: Conn;
    try {
      conn = await iroh<Conn>('iroh_connect', { endpoint, nodeId: there });
    } catch {
      return 'unreachable';
    }
    try {
      const stream = await iroh<number>('iroh_open_bi', { connection: conn.handle });
      await iroh('iroh_send', {
        stream,
        data: b64(`{"to":${JSON.stringify(to)},"from":${JSON.stringify(party)},"record":${json}}`),
      });
      await iroh('iroh_finish', { stream });
      const answer = await readAll(iroh, stream, 16);
      await iroh('iroh_stream_close', { stream });
      return answer === OK ? 'delivered' : 'unreachable';
    } catch {
      return 'unreachable';
    } finally {
      await iroh('iroh_connection_close', { connection: conn.handle }).catch(() => {});
    }
  };

  return {
    party,
    send: async (to, record) => {
      live();
      return deliver(to, checked(to, record));
    },
    deposit: async (to, record) => {
      live();
      return mailboxes.deposit(to, checked(to, record));
    },
    collect: async () => {
      live();
      return ordered(mailboxes.collect(party).map((j) => JSON.parse(j) as Rec<B>));
    },
    reachable: async (other) => {
      live();
      if (!PARTY.test(other)) throw new CourierError('bad-party');
      return other === party || (await directory.lookup(other)) !== null;
    },
    status: () => ({
      viaRelay: false,
      relayAddrs: 0,
      directAddrs: open ? addrs.length : 0,
      connections: open ? connections.size : 0,
    }),
    close: async () => {
      if (!open) return;
      open = false;
      await directory.withdraw(party, target);
      await iroh('iroh_endpoint_close', { endpoint });
      await accepting;
    },
  };
}
