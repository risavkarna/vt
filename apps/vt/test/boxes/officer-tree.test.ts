/**
 * Officers' peers that pass records on for each other (ADR-0010, amendment of 2026-12-30): whoever
 * is away, the others still hold everything any of them writes, and no peer sends a record to more
 * than a few.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { bytesToHex, generateSigningKey, signingPublicKey } from '@cosys/crypto';
import { gen, type Rec, type Registry as Concepts } from '@cosys/meta';
import { afterEach, describe, expect, it } from 'vitest';

import { MemoryHub, NotKept, type Arrival, type CourierBox } from '../../src/boxes/courier';
import { openSqliteStorage } from '../../src/boxes/sqlite';
import type { StorageBox } from '../../src/boxes/storage';
import { watched } from '../../src/boxes/watched';
import { bundleRecords } from '../../src/bundles';
import type { Cadre } from '../../src/cadre';
import { OFFICER, key } from '../../src/concepts';
import { FAN_OUT, OfficerTree, TREE_PLAN, below, reach, type Seat } from '../../src/officer-tree';
import { record } from '../../src/records';
import { HOLDS_ASK, Replicator } from '../../src/replication';
import { Signer } from '../../src/signing';
import { forAll } from '../support/law';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const scratch = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'vt-tree-'));
  dirs.push(d);
  return d;
};
const userOf = (i: number): string => i.toString(16).padStart(32, '0');

describe('who hands records to whom', () => {
  it('joins every peer that is there, and both ends agree', () => {
    const shape = gen.array(gen.int(0, 3), 40);
    const ran = forAll(
      'reach',
      shape,
      (xs) => {
        const size = xs.length + 1;
        const here = (i: number): boolean => i === 0 ? xs.length % 3 !== 0 : xs[i - 1] !== 0;
        const live = Array.from({ length: size }, (_, i) => i).filter(here);
        if (live.length === 0) return true;
        const to = new Map(live.map((i) => [i, reach(size, i, here).filter(here)]));
        for (const [i, js] of to) for (const j of js) if (!to.get(j)?.includes(i)) return false;
        const seen = new Set([live[0] ?? 0]);
        for (const i of seen) for (const j of to.get(i) ?? []) seen.add(j);
        return seen.size === live.length;
      },
      { runs: 400 },
    );
    expect(ran).toBeDefined();
  });

  it('gives a peer no more than its own few when all are there', () => {
    for (let i = 0; i < 101; i++)
      expect(reach(101, i, () => true).length).toBeLessThanOrEqual(FAN_OUT + 1);
    expect(below(101, 0)).toEqual([1, 2, 3, 4]);
  });
});

/** Officers' peers of one hub, each a replicator over its own store, meeting at a memory hub. */
class Peers {
  readonly net = new MemoryHub();
  readonly keys: Uint8Array[] = [];
  readonly ids: string[] = [];
  /** Records each peer sent, bundles counted by what they carry. */
  readonly sent: number[] = [];
  readonly asks: number[] = [];
  private readonly up = new Map<
    number,
    { box: StorageBox; replicator: Replicator; stop: () => Promise<void> }
  >();
  private readonly stores: ReturnType<typeof openSqliteStorage>[] = [];
  private readonly dirs: string[] = [];

  constructor(readonly n: number) {
    for (let i = 0; i < n; i++) {
      const k = generateSigningKey();
      this.keys.push(k);
      this.ids.push(bytesToHex(signingPublicKey(k)));
      this.sent.push(0);
      this.asks.push(0);
      this.stores.push(openSqliteStorage(':memory:'));
      this.dirs.push(scratch());
    }
  }

  start(i: number): void {
    const me = this.ids[i] ?? '';
    const store = watched(this.stores[i]!.box);
    const users = new Map(
      i === 0 ? this.ids.slice(1).map((p, k): [string, string] => [p, userOf(k + 1)]) : [],
    );
    const order = i === 0 ? this.ids.slice(1) : [this.ids[0] ?? ''];
    const cadre = {
      partiesSince: (k: number) => order.slice(k),
      partyCount: () => order.length,
      partyAt: (k: number) => order[k],
      partiesOf: (u: string) => new Set([...users].filter(([, x]) => x === u).map(([p]) => p)),
      wide: () => new Set(i === 0 ? [] : order),
      through: (p: string) => i !== 0 && order.includes(p),
      memberUsers: () => users,
    } as unknown as Cadre;
    let replicator: Replicator | null = null;
    const onArrival: Arrival = async (r, from) => {
      if (!replicator || replicator.take(r, from)) return;
      const rs = bundleRecords(r) ?? [r];
      for (const x of rs) await store.box.append(x);
      if (from !== undefined) replicator.handedTo(from, rs.map((x) => x.id));
      void replicator.push().catch(() => undefined);
    };
    const inner = this.net.join(me, onArrival);
    const courier: CourierBox = {
      ...inner,
      send: (to, r) => {
        if (r.concept === HOLDS_ASK) this.asks[i]!++;
        else if (!r.concept.startsWith('cosys-') || bundleRecords(r))
          this.sent[i]! += (bundleRecords(r) ?? [r]).length;
        return inner.send(to, r);
      },
    };
    const shared = (() => ({ admits: () => true })) as unknown as () => Concepts;
    const tree = new OfficerTree(this.dirs[i] ?? '', me, this.keys[i]!, cadre.through);
    replicator = new Replicator(store.box, () => courier, cadre, shared, store.drain, tree);
    const r = replicator;
    this.up.set(i, {
      box: store.box,
      replicator: r,
      stop: async () => {
        r.close();
        await courier.close();
      },
    });
  }

  async stop(i: number): Promise<void> {
    await this.up.get(i)?.stop();
    this.up.delete(i);
  }

  async write(i: number, id: string, extra: Partial<Rec> = {}): Promise<void> {
    await (this.up.get(i)?.box ?? this.stores[i]!.box).append(
      record({ concept: 'c@1', author: 'a', stamp: 1, entity: id, body: {}, ...extra }),
    );
  }

  push(i: number): Promise<void> {
    return this.up.get(i)?.replicator.push() ?? Promise.resolve();
  }

  async heldBy(i: number): Promise<number> {
    return (await this.stores[i]!.box.log()).length;
  }

  /** Waits until each of these peers holds `k` records. */
  async all(who: readonly number[], k: number, ms = 20_000): Promise<void> {
    const end = Date.now() + ms;
    for (;;) {
      const held = await Promise.all(who.map((i) => this.heldBy(i)));
      if (held.every((x) => x === k)) return;
      if (Date.now() > end) throw new Error(`held ${held.join(' ')}, not ${String(k)}`);
      await new Promise((r) => setTimeout(r, 10));
    }
  }
}

const range = (n: number): number[] => Array.from({ length: n }, (_, i) => i);

async function seated(n: number, more = 0): Promise<{ peers: Peers; held: number }> {
  const peers = new Peers(n);
  for (const i of range(n)) peers.start(i);
  for (let i = 1; i < n; i++)
    await peers.write(0, `o${String(i)}`, { concept: key(OFFICER), body: { user: userOf(i) } });
  for (let i = 0; i < more; i++) await peers.write(0, `m${String(i)}`);
  await peers.push(0);
  await peers.all(range(n), n - 1 + more);
  // Everyone has the plan once the hub sends only to those right below it.
  const end = Date.now() + 10_000;
  for (let k = 0; ; k++) {
    const before = peers.sent[0]!;
    await peers.write(0, `probe${String(k)}`);
    await peers.push(0);
    await peers.all(range(n), n + more + k);
    if (peers.sent[0]! - before <= FAN_OUT) return { peers, held: n + more + k };
    if (Date.now() > end) throw new Error('the hub still sends to every officer');
  }
}

describe('officers that pass records on', () => {
  it('each hold what any of them writes, and none sends it to more than a few', async () => {
    const { peers, held } = await seated(22);
    const before = [...peers.sent];
    for (const i of range(22)) {
      await peers.write(i, `r${String(i)}`);
      await peers.push(i);
    }
    await peers.all(range(22), held + 22);
    // 22 records, each across each branch of the tree once.
    const sent = peers.sent.map((x, i) => x - before[i]!);
    expect(sent.reduce((a, b) => a + b, 0)).toBe(22 * 21);
    expect(Math.max(...sent)).toBeLessThanOrEqual(22 * (FAN_OUT + 1));
    for (const i of range(22)) await peers.stop(i);
  }, 60_000);

  it('go round one that is away, and it catches up when it is back', async () => {
    const { peers, held } = await seated(12, 400);
    // The first officer has four below it.
    await peers.stop(1);
    const rest = range(12).filter((i) => i !== 1);
    await peers.write(5, 'from below');
    await peers.write(11, 'from beside');
    await peers.push(5);
    await peers.push(11);
    await peers.all(rest, held + 2, 30_000);
    const before = peers.sent.reduce((a, b) => a + b, 0);
    peers.start(1);
    await peers.push(1);
    await peers.all(range(12), held + 2, 60_000);
    // What it held already was compared, not sent again to each neighbour.
    expect(peers.asks[1]).toBeGreaterThan(0);
    expect(peers.sent.reduce((a, b) => a + b, 0) - before).toBeLessThan(2 * (held + 2));
    await peers.write(1, 'back');
    await peers.push(1);
    await peers.all(range(12), held + 3, 60_000);
    for (const i of range(12)) await peers.stop(i);
  }, 150_000);

  it('go round the hub when it is away', async () => {
    const { peers, held } = await seated(8);
    await peers.stop(0);
    await peers.write(5, 'no hub');
    await peers.push(5);
    await peers.all(range(8).slice(1), held + 1, 30_000);
    for (const i of range(8)) await peers.stop(i);
  }, 60_000);
});

describe('a plan', () => {
  const hubKey = generateSigningKey();
  const hub = bytesToHex(signingPublicKey(hubKey));
  const me = bytesToHex(signingPublicKey(generateSigningKey()));
  const other = bytesToHex(signingPublicKey(generateSigningKey()));
  const plan = (secret: Uint8Array, seats: readonly Seat[]): Rec =>
    new Signer(`peer/${hub}`, 'person', secret).sign(
      record({ concept: TREE_PLAN, author: `peer/${hub}`, stamp: 1, entity: 't', body: { hub, seats } }),
    );
  const seats: Seat[] = [
    [me, userOf(1)],
    ...range(3).map((i): Seat => [String(i).repeat(64), userOf(i + 2)]),
    [other, userOf(9)],
  ];
  const tree = (dir: string, through = true): OfficerTree =>
    new OfficerTree(dir, me, generateSigningKey(), () => through);

  it('is taken only from a hub this peer joined through, signed by it', () => {
    expect(() => tree(scratch(), false).take(plan(hubKey, seats))).toThrow(NotKept);
    const forged = tree(scratch());
    expect(forged.take(plan(generateSigningKey(), seats))).toBe(true);
    expect(forged.has(other)).toBe(false);
    const dir = scratch();
    tree(dir).take(plan(hubKey, seats));
    // Read back by a peer that starts again; a shorter plan is an older one.
    const again = tree(dir);
    expect(again.has(other)).toBe(true);
    again.take(plan(hubKey, seats.slice(0, 2)));
    expect(again.has(other)).toBe(true);
  });

  it('sends nothing to a seat whose user this peer does not hold as an officer', () => {
    const t = tree(scratch());
    t.take(plan(hubKey, seats));
    const to = (officer: boolean): ReadonlySet<string> =>
      t.routes(
        () => officer,
        () => false,
      ).to;
    expect([...to(true)].sort()).toEqual([hub, other].sort());
    expect([...to(false)]).toEqual([hub]);
  });
});
