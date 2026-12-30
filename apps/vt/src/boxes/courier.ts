/**
 * The courier box (ADR-0010 §1): how records move between parties.
 *
 * `send` hands a record to a party that is online now and says whether it arrived. `deposit` leaves
 * it in the party's mailbox, which the party empties with `collect` when it is next online; a
 * mailbox is deleted on collection. `reachable` says whether a party is online. Engines reach the
 * network only through this interface: iroh with CouchDB mailboxes by default, Sereus and FRET on
 * the bridge, and in vt's own tests the in-process hub here or the loopback relay
 * (`src/relay/`), which pass the same conformance suite (`test/boxes/courier.test.ts`).
 *
 * A courier moves records; it does not judge them. A party validates what arrives (plan 1.3), so a
 * courier checks only a record's shape and size, and keeps two different records that claim one id
 * apart rather than choosing between them.
 *
 * @module
 */

import { canonical, type Rec } from '@cosys/meta';

/** A party's address: its peer id. */
export const PARTY = /^[A-Za-z0-9]{8,128}$/;

/** The largest record a courier carries, as UTF-8 JSON. */
export const MAX_RECORD_BYTES = 256 * 1024;
/** The most one mailbox holds, as UTF-8 JSON, before deposits to it are refused. */
export const MAILBOX_BYTES = 16 * 1024 * 1024;
/** The most mailboxes a courier holds at once. */
export const MAILBOXES = 4096;

/** What the readback verb reports of the courier (deviation X8): its link to a relay, if any. */
export interface CourierStatus {
  /** The courier reaches other parties through a relay, and the link is up. */
  readonly viaRelay: boolean;
  /** Addresses at which other parties reach this one through the relay. */
  readonly relayAddrs: number;
  /**
   * Addresses that bypass the relay: 0 for the hub and the relay courier, the endpoint's own for
   * iroh. The daemons run on the relay courier, so their readback says 0 (X8).
   */
  readonly directAddrs: number;
  /** Open connections to the relay. */
  readonly connections: number;
}

/** Called with each record `send` hands to this party; `send` reports it once this returns. */
/**
 * What a party does with a record that arrives. `from` is the party that sent it, when the courier
 * knows: a hint for scheduling (a hub waits to hand on a member's push), never a reason to trust it.
 */
export type Arrival<B = unknown> = (record: Rec<B>, from?: string) => void | Promise<void>;

export type Sent = 'delivered' | 'unreachable';
export type Deposited = 'deposited' | { readonly refused: 'mailbox-full' };

export interface CourierBox<B = unknown> {
  /** This party's address. */
  readonly party: string;
  /** Hands the record to `to` if it is online now. Nothing is kept for a party that is not. */
  send(to: string, record: Rec<B>): Promise<Sent>;
  /** Leaves the record in `to`'s mailbox, online or not. The same record twice is kept once. */
  deposit(to: string, record: Rec<B>): Promise<Deposited>;
  /** Empties this party's mailbox and returns what it held, in canonical order. */
  collect(): Promise<readonly Rec<B>[]>;
  /** Whether `party` is online now. */
  reachable(party: string): Promise<boolean>;
  status(): CourierStatus;
  /** Takes this party offline. Every later call fails with `CourierError('closed')`. */
  close(): Promise<void>;
}

/** The operations a courier box offers: these and no others. */
export const COURIER_OPS = ['send', 'deposit', 'collect', 'reachable', 'status', 'close'] as const;

/**
 * Thrown by an arrival that could not keep the record (its disk failed, or its store is closing).
 * The courier then does not say `delivered`, so the sender offers the record again. Any other error
 * is the receiver's own business: the record arrived.
 */
export class NotKept extends Error {
  override readonly name = 'NotKept';
}

export type CourierFault = 'closed' | 'bad-party' | 'bad-record' | 'too-large' | 'party-online';

export class CourierError extends Error {
  override readonly name = 'CourierError';
  constructor(readonly reason: CourierFault) {
    super(reason);
  }
}

const isString = (x: unknown): x is string => typeof x === 'string';

/** A record's shape: what a courier checks before it carries one. */
export function isRec(x: unknown): x is Rec {
  if (typeof x !== 'object' || x === null || Array.isArray(x)) return false;
  const r = x as Record<string, unknown>;
  return (
    isString(r.id) &&
    isString(r.concept) &&
    isString(r.author) &&
    isString(r.entity) &&
    typeof r.stamp === 'number' &&
    Number.isFinite(r.stamp) &&
    Array.isArray(r.refs) &&
    r.refs.every(
      (l: unknown) =>
        typeof l === 'object' &&
        l !== null &&
        isString((l as Record<string, unknown>).role) &&
        isString((l as Record<string, unknown>).target),
    ) &&
    'body' in r
  );
}

/** The record as the wire carries it, or the fault that stops it. */
export function wire(record: unknown): string | CourierFault {
  if (!isRec(record)) return 'bad-record';
  const json = JSON.stringify(record);
  if (Buffer.byteLength(json, 'utf8') > MAX_RECORD_BYTES) return 'too-large';
  return json;
}

/** Throws the fault for a bad party or record; returns the record's wire form. */
export function checked(to: string, record: unknown): string {
  if (!PARTY.test(to)) throw new CourierError('bad-party');
  const json = wire(record);
  if (json === 'bad-record' || json === 'too-large') throw new CourierError(json);
  return json as string;
}

/** Records in canonical order, ties broken by their wire form, so every courier agrees. */
export const ordered = <B>(records: Rec<B>[]): Rec<B>[] =>
  records.sort((a, b) => canonical(a, b) || cmp(JSON.stringify(a), JSON.stringify(b)));

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Every party's mailbox, held as wire forms. Shared by the in-process hub and the loopback relay,
 * so the two keep mailboxes by one rule.
 */
export class Mailboxes {
  private readonly boxes = new Map<string, { readonly held: Set<string>; bytes: number }>();

  deposit(to: string, json: string): Deposited {
    let box = this.boxes.get(to);
    if (box?.held.has(json)) return 'deposited';
    const size = Buffer.byteLength(json, 'utf8');
    if (!box && this.boxes.size >= MAILBOXES) return { refused: 'mailbox-full' };
    if (box && box.bytes + size > MAILBOX_BYTES) return { refused: 'mailbox-full' };
    if (!box) {
      box = { held: new Set(), bytes: 0 };
      this.boxes.set(to, box);
    }
    box.held.add(json);
    box.bytes += size;
    return 'deposited';
  }

  /** Empties the party's mailbox: what it held, as wire forms. The mailbox is deleted. */
  collect(party: string): string[] {
    const box = this.boxes.get(party);
    this.boxes.delete(party);
    return box ? [...box.held] : [];
  }
}

/**
 * The in-process courier: parties in one process meet at a hub. A party is online from `join` until
 * its courier is closed, and may join again after.
 */
export class MemoryHub<B = unknown> {
  private readonly online = new Map<string, Arrival<B>>();
  private readonly mailboxes = new Mailboxes();

  join(party: string, onArrival: Arrival<B>): CourierBox<B> {
    if (!PARTY.test(party)) throw new CourierError('bad-party');
    if (this.online.has(party)) throw new CourierError('party-online');
    this.online.set(party, onArrival);
    let open = true;
    const live = (): void => {
      if (!open) throw new CourierError('closed');
    };
    return {
      party,
      send: async (to, record) => {
        live();
        const json = checked(to, record);
        const there = this.online.get(to);
        if (!there) return 'unreachable';
        try {
          await there(JSON.parse(json) as Rec<B>, party);
        } catch (e) {
          if (e instanceof NotKept) return 'unreachable';
          // What the receiver does with a record is its own business; it arrived.
        }
        return 'delivered';
      },
      deposit: async (to, record) => {
        live();
        return this.mailboxes.deposit(to, checked(to, record));
      },
      collect: async () => {
        live();
        return ordered(this.mailboxes.collect(party).map((j) => JSON.parse(j) as Rec<B>));
      },
      reachable: async (other) => {
        live();
        if (!PARTY.test(other)) throw new CourierError('bad-party');
        return this.online.has(other);
      },
      status: () => ({ viaRelay: false, relayAddrs: 0, directAddrs: 0, connections: 0 }),
      close: async () => {
        if (!open) return;
        open = false;
        this.online.delete(party);
      },
    };
  }
}
