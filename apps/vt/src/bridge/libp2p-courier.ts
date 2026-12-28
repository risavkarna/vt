/**
 * The bridge courier box (ADR-0010 §3, plan task 7.4, first slice): a party's courier over the node
 * Optimystic builds (`@optimystic/db-p2p` 1.32.0's `createLibp2pNode`: libp2p over TCP with Noise and
 * yamux, and FRET's ring beside it), the network upstream `vt` runs on. Each party runs one client
 * node, which stores no blocks, and speaks vt's own protocol `/cosys-vt/courier/1` on it.
 *
 * - **Where a party listens** comes from the same `PeerDirectory` the iroh courier uses, here as the
 *   node's loopback multiaddr. A second join of a party that is announced is `party-online`.
 * - **`send` is one stream**: the wire form of `{ to, record }`, then the sender closes its side;
 *   the receiver checks it is a record for this party, hands it to `onArrival`, answers `ok` and
 *   closes. `delivered` means the `ok` came back; a party not announced, or not dialled, is
 *   `unreachable`, and nothing is kept.
 * - **Mailboxes** are a store the caller hands in (`Mailboxes` in memory, or any `MailboxStore`).
 *   In memory they are shared only within a process, so deposits between processes strand in the
 *   sender; the daemon's bridge opening therefore hands in file-backed mailboxes over the stack
 *   directory (`FileMailboxes` in `stacks.ts`), and an in-memory caller shares one instance
 *   across its parties, as the conformance suite does. Mailboxes in an Optimystic collection,
 *   and routing to a party by FRET rather than a directory, are the rest of 7.4.
 *
 * @module
 */

import { multiaddr } from '@multiformats/multiaddr';
import { createLibp2pNode } from '@optimystic/db-p2p';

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
} from '../boxes/courier';
import type { MailboxStore } from '../boxes/couch-mailbox';
import type { PeerDirectory } from '../boxes/iroh-courier';

export const PROTOCOL = '/cosys-vt/courier/1';
const OK = 'ok';

/** The parts of a libp2p stream this courier uses. */
interface Stream extends AsyncIterable<Uint8Array | { subarray(): Uint8Array }> {
  send(data: Uint8Array): boolean;
  close(): Promise<void>;
  abort(err: Error): void;
}

interface Node {
  handle(protocol: string, handler: (stream: Stream) => void | Promise<void>): Promise<void>;
  dialProtocol(addr: unknown, protocol: string): Promise<Stream>;
  getMultiaddrs(): { toString(): string }[];
  stop(): Promise<void>;
}

/** Reads a stream to its end, refusing more than `limit` bytes. */
async function readAll(s: Stream, limit: number): Promise<string | null> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const chunk of s) {
    const bytes = chunk instanceof Uint8Array ? chunk : chunk.subarray();
    size += bytes.length;
    if (size > limit) return null;
    parts.push(Buffer.from(bytes));
  }
  return Buffer.concat(parts).toString('utf8');
}

/** Joins as `party` on network `network`: starts a client node, announces it, and serves the courier protocol. */
export async function joinLibp2p<B = unknown>(
  directory: PeerDirectory,
  network: string,
  party: string,
  onArrival: Arrival<B>,
  mailboxes: Mailboxes | MailboxStore = new Mailboxes(),
): Promise<CourierBox<B> & { readonly address: string }> {
  if (!PARTY.test(party)) throw new CourierError('bad-party');
  const node = (await createLibp2pNode({
    networkName: network,
    bootstrapNodes: [],
    servesBlocks: false,
    listenAddrs: ['/ip4/127.0.0.1/tcp/0'],
  } as Parameters<typeof createLibp2pNode>[0])) as unknown as Node;
  const target = String(node.getMultiaddrs()[0]);
  if ((await directory.announce(party, target)) === 'party-online') {
    await node.stop();
    throw new CourierError('party-online');
  }
  let open = true;
  const live = (): void => {
    if (!open) throw new CourierError('closed');
  };

  await node.handle(PROTOCOL, async (stream) => {
    try {
      const text = await readAll(stream, MAX_RECORD_BYTES + 1024);
      type Message = { readonly to?: unknown; readonly record?: unknown };
      let m: Message | null = null;
      try {
        m = text === null ? null : (JSON.parse(text) as Message);
      } catch {
        m = null;
      }
      if (!m || m.to !== party || !isRec(m.record)) {
        stream.abort(new Error('not a record for this party'));
        return;
      }
      try {
        await onArrival(m.record as Rec<B>);
      } catch (e) {
        // Not kept, so not answered `ok`: the sender offers it again.
        if (e instanceof NotKept) return void stream.abort(e);
        // What this party does with a record is its own business; it arrived.
      }
      stream.send(new TextEncoder().encode(OK));
      await stream.close();
    } catch {
      // The sender went away mid-stream: it will not hear `ok`, and reports what it saw.
    }
  });

  const deliver = async (to: string, json: string): Promise<Sent> => {
    if (to === party) {
      try {
        await onArrival(JSON.parse(json) as Rec<B>);
      } catch (e) {
        if (e instanceof NotKept) return 'unreachable';
        // It arrived.
      }
      return 'delivered';
    }
    const there = await directory.lookup(to);
    if (there === null) return 'unreachable';
    try {
      const s = await node.dialProtocol(multiaddr(there), PROTOCOL);
      s.send(new TextEncoder().encode(`{"to":${JSON.stringify(to)},"record":${json}}`));
      await s.close();
      return (await readAll(s, 16)) === OK ? 'delivered' : 'unreachable';
    } catch {
      return 'unreachable';
    }
  };

  return {
    party,
    // This node's own listen multiaddr, announced in the directory: the contact a founding
    // lists on this stack, where no relay is dialed and peers find each other by that directory.
    address: target,
    send: async (to, record) => {
      live();
      return deliver(to, checked(to, record));
    },
    deposit: async (to, record) => {
      live();
      return await mailboxes.deposit(to, checked(to, record));
    },
    collect: async () => {
      live();
      return ordered((await mailboxes.collect(party)).map((j) => JSON.parse(j) as Rec<B>));
    },
    reachable: async (other) => {
      live();
      if (!PARTY.test(other)) throw new CourierError('bad-party');
      return other === party || (await directory.lookup(other)) !== null;
    },
    status: () => ({
      viaRelay: false,
      relayAddrs: 0,
      directAddrs: open ? 1 : 0,
      connections: 0,
    }),
    close: async () => {
      if (!open) return;
      open = false;
      await directory.withdraw(party, target);
      await node.stop();
    },
  };
}
