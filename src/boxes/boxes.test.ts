import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { LawFailure, PenLog, type Rec } from '@cosys/meta';

import { courierConformance, storageConformance } from './conformance';
import { MemoryNetwork, MemoryStorageBox } from './memory';
import { SqliteStorageBox } from './sqlite';
import type { Arrival, StorageBox } from './storage';

describe('in-process boxes pass the conformance laws (ADR-0010 §4)', () => {
  it('storage: order free, holds what was added, pen only, quarantine, as of', async () => {
    const runs = await storageConformance((arrival) => new MemoryStorageBox(arrival));
    expect(Object.keys(runs)).toEqual([
      'order-free',
      'holds-what-was-added',
      'pen-only',
      'quarantine',
      'as-of',
    ]);
  });

  it('courier: delivery equivalence and no sending while off line', async () => {
    const runs = await courierConformance(() => new MemoryNetwork());
    expect(Object.keys(runs)).toEqual(['delivery', 'offline-sender']);
  });
});

describe('the laws catch a box that breaks them', () => {
  /** A storage box that lets a later record overwrite a held id: what pen only forbids. */
  class PencilBox implements StorageBox {
    private byId = new Map<string, Rec>();
    constructor(private readonly arrival: Arrival = () => null) {}
    append(r: Rec) {
      const reason = this.arrival(r);
      if (reason) return Promise.resolve({ kind: 'quarantined' as const, reason });
      const had = this.byId.has(r.id);
      this.byId.set(r.id, r);
      return Promise.resolve(had ? { kind: 'held' as const } : { kind: 'added' as const });
    }
    log(asOf?: number) {
      const all = PenLog.of([...this.byId.values()]);
      return Promise.resolve(asOf === undefined ? all : all.asOf(asOf));
    }
    view<T>(v: { of: (rs: readonly Rec[]) => T }) {
      return Promise.resolve(v.of([...this.byId.values()]));
    }
    quarantined() {
      return Promise.resolve([]);
    }
  }

  it('an overwriting store fails pen only, with its seed', async () => {
    await expect(storageConformance((a) => new PencilBox(a))).rejects.toBeInstanceOf(LawFailure);
  });

  it('a courier that drops mailbox deposits fails delivery', async () => {
    class Leaky extends MemoryNetwork {
      override deliver(to: string, r: Rec) {
        return this.isOnline(to) ? super.deliver(to, r) : 'deposited';
      }
    }
    await expect(courierConformance(() => new Leaky())).rejects.toBeInstanceOf(LawFailure);
  });
});

describe('the mailbox', () => {
  it('holds a record for an off-line party until it comes back and collects, then empties', async () => {
    const net = new MemoryNetwork();
    const a = net.courier('officer-1');
    const b = net.courier('voter-a');
    net.setOnline('voter-a', false);
    const r: Rec = {
      id: 'x',
      concept: 'test@1',
      author: 'officer-1',
      stamp: 1,
      entity: 'e1',
      refs: [],
      body: 0,
    };
    expect(await a.send('voter-a', r)).toBe('deposited');
    expect(await b.collect()).toEqual([]);
    net.setOnline('voter-a', true);
    expect((await b.collect()).map((x) => x.id)).toEqual(['x']);
    expect(net.waiting('voter-a')).toBe(0);
  });
});

describe('the SQLite storage box (plan 7.1)', () => {
  it('passes the same conformance laws as the in-process box (K3)', async () => {
    const runs = await storageConformance((arrival) => new SqliteStorageBox(arrival));
    expect(Object.keys(runs)).toContain('pen-only');
  });

  it('refuses UPDATE and DELETE in the database itself, on records and quarantine', async () => {
    const box = new SqliteStorageBox((r) => (r.author === 'mallory' ? 'not on the roll' : null));
    const r = {
      id: 'r1',
      concept: 'c',
      author: 'a',
      stamp: 1,
      entity: 'e',
      refs: [],
      body: { n: 1 },
    };
    await box.append(r);
    await box.append({ ...r, id: 'r2', author: 'mallory' });
    expect(() => box.unguardedForTests("update records set stamp = 2 where id = 'r1'")).toThrow(
      /pen only/,
    );
    expect(() => box.unguardedForTests('delete from records')).toThrow(/pen only/);
    expect(() => box.unguardedForTests('delete from quarantine')).toThrow(/pen only/);
    expect(() =>
      box.unguardedForTests(
        "insert or replace into records (id, stamp, rec) values ('r1', 1, '{}')",
      ),
    ).toThrow(/pen only/);
    expect(() =>
      box.unguardedForTests(
        "insert into records (id, stamp, rec) values ('r1', 1, '{}') on conflict (id) do update set rec = excluded.rec",
      ),
    ).toThrow(/pen only/);
    expect((await box.log()).records()).toEqual([r]);
    expect(await box.quarantined()).toHaveLength(1);
    box.close();
  });

  it('keeps what it holds across a reopen of the same file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vt-sqlite-'));
    const path = join(dir, 'party.db');
    const r = {
      id: 'r1',
      concept: 'c',
      author: 'a',
      stamp: 1,
      entity: 'e',
      refs: [],
      body: { n: 1 },
    };
    const a = new SqliteStorageBox(undefined, path);
    await a.append(r);
    a.close();
    const b = new SqliteStorageBox(undefined, path);
    expect(await b.append(r)).toEqual({ kind: 'held' });
    await expect(b.append({ ...r, body: { n: 2 } })).rejects.toThrow(/different record/);
    b.close();
    rmSync(dir, { recursive: true });
  });
});
