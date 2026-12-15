/**
 * The stack selector's bridge half (ADR-0010 §2, §3; plan 7.5): vt runs on the CoSys stack by
 * default (SQLite storage, the loopback relay courier) and can be pointed at the bridge stack
 * (Quereus storage, the libp2p courier) with `--stack bridge` on a daemon start, `VT_STACK=bridge`
 * in its environment, or `--stack bridge` on the script runner. `src/boxes/stacks.ts` holds the
 * shared names and the CoSys opening, so the daemon's start arguments never import this folder at
 * run time; this file is the one place the bridge openings live, beside the boxes they open.
 *
 * Limits of this slice, stated rather than hidden (plan 7.3, 7.4): a bridge daemon's store is
 * SQLite-backed (a per-peer file, ADR-0010 amendment of 2026-12-15), so its records survive a
 * restart; the script runner's lazy bridge box stays in Quereus's memory module. A bridge
 * daemon's mailboxes are file-backed in the stack directory (`FileMailboxes` below), so a
 * deposit from one process waits for the party that collects it in another: deposits carry the
 * registration ceremony, so they are load-bearing, not an optimisation (retrospect
 * `docs/review/2026-12-15-bridge-registration-retrospect.md`). A caller that hands in its own
 * mailboxes keeps responsibility for sharing them across its parties. The three-way
 * differential (`test/diff/three-way.test.ts`) therefore still reads scripts with no restarted
 * label and says so: restart durability of records is proven by the box test, not by the
 * differential.
 *
 * @module
 */

import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';

import {
  CourierError,
  MAILBOXES,
  MAILBOX_BYTES,
  PARTY,
  type Arrival,
  type CourierBox,
  type Deposited,
  type Mailboxes,
} from '../boxes/courier';
import type { MailboxStore } from '../boxes/couch-mailbox';
import { MemoryDirectory, type PeerDirectory } from '../boxes/iroh-courier';
import type { StorageBox } from '../boxes/storage';
import { joinLibp2p } from './libp2p-courier';
import { openQuereusStorage } from './quereus-storage';

/** A bridge storage box opened lazily: the first call opens it, so a synchronous caller can hold one. */
export function lazyBridgeStorage<B = unknown>(clock: () => number = Date.now): StorageBox<B> {
  let opening: Promise<StorageBox<B>> | null = null;
  const box = (): Promise<StorageBox<B>> => (opening ??= openQuereusStorage<B>(clock).then((s) => s.box));
  return {
    append: async (record) => (await box()).append(record),
    log: async (asOf) => (await box()).log(asOf),
    view: async (v, asOf) => (await box()).view(v, asOf),
    quarantine: async (record, reason) => (await box()).quarantine(record, reason),
    quarantined: async () => (await box()).quarantined(),
  };
}

/** Opens a bridge storage box, with the close the daemon's other stack has (Quereus has none to call). */
export async function openBridgeStorage<B = unknown>(
  clock: () => number = Date.now,
  path?: string,
): Promise<{ readonly box: StorageBox<B>; close(): void }> {
  const s = await openQuereusStorage<B>(clock, path);
  return { box: s.box, close: () => s.close() };
}

/**
 * A peer directory over files in one shared directory, so bridge daemons in separate processes find
 * each other: `announce` writes the party's file atomically, `lookup` reads it, `withdraw` removes
 * it. A file left by a dead process is withdrawn only if its own party comes back and withdraws that
 * same target, which is the in-memory directory's rule too.
 */
export class FileDirectory implements PeerDirectory {
  private readonly dir: string;
  constructor(dir: string) {
    this.dir = resolve(dir);
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
  }
  private file(party: string): string {
    return join(this.dir, `${party}.addr`);
  }
  private read(party: string): string | null {
    try {
      const text = readFileSync(this.file(party), 'utf8').trim();
      return text === '' ? null : text;
    } catch {
      return null;
    }
  }
  async announce(party: string, target: string): Promise<'ok' | 'party-online'> {
    if (this.read(party) !== null) return 'party-online';
    const tmp = join(this.dir, `.${party}.${process.pid}.tmp`);
    writeFileSync(tmp, `${target}\n`, { mode: 0o600, flag: 'w' });
    renameSync(tmp, this.file(party));
    return 'ok';
  }
  async withdraw(party: string, target: string): Promise<void> {
    if (this.read(party) === target) {
      try {
        unlinkSync(this.file(party));
      } catch {
        // already gone
      }
    }
  }
  async lookup(party: string): Promise<string | null> {
    return this.read(party);
  }
}

/**
 * Mailboxes as files under the stack directory: one file per held record in the party's box
 * directory, named by the SHA-256 of its wire form, so the same record deposited twice is kept
 * once and two records claiming one id stay apart, as every courier keeps them. A deposit lands
 * on the shared directory atomically (a temporary file renamed into place), so it waits there
 * for the party to collect it from its own process, online or not; `collect` reads exactly the
 * files it found and deletes those, so a deposit that lands meanwhile stays for the next
 * collection. The limits are every courier's: `MAILBOX_BYTES` per box, `MAILBOXES` boxes holding
 * anything. A mailbox is transport, not a fact store (ADR-0001): files are deleted on collection.
 */
export class FileMailboxes implements MailboxStore {
  private readonly root: string;
  constructor(dir: string) {
    this.root = resolve(join(dir, 'mailboxes'));
  }

  private box(to: string): string {
    return join(this.root, to);
  }

  private files(dir: string): string[] {
    try {
      return readdirSync(dir).filter((f) => f.endsWith('.json'));
    } catch {
      return [];
    }
  }

  private inUse(): number {
    try {
      return readdirSync(this.root).filter((d) => this.files(join(this.root, d)).length > 0)
        .length;
    } catch {
      return 0;
    }
  }

  async deposit(to: string, json: string): Promise<Deposited> {
    if (!PARTY.test(to)) throw new CourierError('bad-party');
    const dir = this.box(to);
    const name = `${createHash('sha256').update(json).digest('hex')}.json`;
    const held = this.files(dir);
    if (held.includes(name)) return 'deposited';
    if (held.length === 0 && this.inUse() >= MAILBOXES) return { refused: 'mailbox-full' };
    const bytes = held.reduce((n, f) => {
      try {
        return n + statSync(join(dir, f)).size;
      } catch {
        return n;
      }
    }, 0);
    if (bytes + Buffer.byteLength(json, 'utf8') > MAILBOX_BYTES)
      return { refused: 'mailbox-full' };
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = join(dir, `.${name}.${process.pid}.tmp`);
    writeFileSync(tmp, json, { mode: 0o600, flag: 'w' });
    renameSync(tmp, join(dir, name));
    return 'deposited';
  }

  async collect(party: string): Promise<string[]> {
    if (!PARTY.test(party)) throw new CourierError('bad-party');
    const dir = this.box(party);
    const out: string[] = [];
    for (const f of this.files(dir)) {
      const path = join(dir, f);
      let json: string;
      try {
        json = readFileSync(path, 'utf8');
      } catch {
        continue;
      }
      out.push(json);
      try {
        unlinkSync(path);
      } catch {
        // already gone: the next collection simply does not see it twice
      }
    }
    if (existsSync(dir)) {
      try {
        rmSync(dir, { recursive: false });
      } catch {
        // a deposit landed meanwhile: its directory and files stay for the next collection
      }
    }
    return out;
  }
}

/** Joins the bridge courier over a file directory in `dir`, on `network`, as `party`. */
export async function bridgeCourier<B = unknown>(
  dir: string,
  network: string,
  party: string,
  onArrival: Arrival<B>,
  mailboxes?: Mailboxes | MailboxStore,
): Promise<CourierBox<B> & { readonly address: string }> {
  return joinLibp2p<B>(
    new FileDirectory(dir),
    network,
    party,
    onArrival,
    mailboxes ?? new FileMailboxes(dir),
  );
}

export { MemoryDirectory };
