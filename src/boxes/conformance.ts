/**
 * The conformance laws every storage box and courier box passes before it is wired in (ADR-0010 §4,
 * laws K1 to K3). The in-process boxes pass them first; a SQLite, CouchDB, iroh or bridge box is then
 * checked by the same laws, so any two conforming boxes give the same views and the same holdings.
 *
 * Boxes are async, so these laws run with `forAllAsync`: a seeded Mulberry32 draw, as `@cosys/meta`'s
 * `forAll`, without shrinking.
 *
 * @module
 */

import {
  LawFailure,
  gen,
  jsonEquals,
  mulberry32,
  type Gen,
  type Rec,
  type View,
} from '@cosys/meta';

import type { CourierBox } from './courier';
import type { Arrival, StorageBox } from './storage';

export interface AsyncOptions {
  readonly seed?: number;
  readonly runs?: number;
}

/** Checks an async law on `runs` seeded draws; throws `LawFailure` with the seed and the input. */
export async function forAllAsync<T>(
  name: string,
  g: Gen<T>,
  law: (x: T) => Promise<boolean>,
  options: AsyncOptions = {},
): Promise<number> {
  const seed = options.seed ?? 1;
  const runs = options.runs ?? 100;
  const rand = mulberry32(seed);
  for (let i = 0; i < runs; i++) {
    const x = g(rand);
    let ok: boolean;
    try {
      ok = await law(x);
    } catch {
      ok = false;
    }
    if (!ok) throw new LawFailure(name, seed, i, x);
  }
  return runs;
}

// Small sets, so repeats and ties are common.
const PARTIES: readonly string[] = ['officer-1', 'officer-2', 'voter-a', 'voter-b'];

/** A record whose id is drawn with its content: one id names one record. */
export const recordGen: Gen<Rec<number>> = (r) => {
  const author = gen.pick(PARTIES)(r);
  const entity = gen.pick(['e1', 'e2'])(r);
  const stamp = gen.int(1, 4)(r);
  const body = gen.int(0, 3)(r);
  return {
    id: `t/${author}/${entity}/${stamp}/${body}`,
    concept: 'test@1',
    author,
    stamp,
    entity,
    refs: [],
    body,
  };
};

const ids = (rs: readonly Rec[]): string[] => [...new Set(rs.map((x) => x.id))].sort();

const total: View<number> = {
  name: 'total',
  of: (records) => records.reduce((s, x) => s + (typeof x.body === 'number' ? x.body : 0), 0),
};

/** Refuses odd bodies, for the quarantine law. */
const evenOnly: Arrival = (r) =>
  typeof r.body === 'number' && r.body % 2 === 1 ? 'odd body' : null;

/**
 * The storage box laws. `make` builds a fresh, empty box with the given arrival check.
 * Returns the number of runs of each law.
 */
export async function storageConformance(
  make: (arrival?: Arrival) => StorageBox,
  options: AsyncOptions = {},
): Promise<Record<string, number>> {
  const batch = gen.array(recordGen, 10);
  const out: Record<string, number> = {};

  out['order-free'] = await forAllAsync(
    'storage: the log and its views do not depend on append order',
    batch,
    async (rs) => {
      const a = make();
      const b = make();
      for (const x of rs) await a.append(x);
      for (const x of [...rs].reverse()) await b.append(x);
      const [la, lb] = [await a.log(), await b.log()];
      return (
        jsonEquals(ids(la.records()), ids(lb.records())) &&
        (await a.view(total)) === (await b.view(total))
      );
    },
    options,
  );

  out['holds-what-was-added'] = await forAllAsync(
    'storage: the log holds every appended record, once',
    batch,
    async (rs) => {
      const box = make();
      for (const x of rs) await box.append(x);
      for (const x of rs) if ((await box.append(x)).kind !== 'held') return false;
      return jsonEquals(ids((await box.log()).records()), ids(rs));
    },
    options,
  );

  out['pen-only'] = await forAllAsync(
    'storage: a different record under a held id is refused (K3)',
    recordGen,
    async (x) => {
      const box = make();
      await box.append(x);
      try {
        await box.append({ ...x, body: (x.body + 1) % 4 });
        return false;
      } catch {
        const held = (await box.log()).get(x.id);
        return held !== undefined && held.body === x.body;
      }
    },
    options,
  );

  out['quarantine'] = await forAllAsync(
    'storage: a refused record is quarantined and never in a view (ADR-0002)',
    batch,
    async (rs) => {
      const box = make(evenOnly);
      for (const x of rs) await box.append(x);
      const log = await box.log();
      const q = await box.quarantined();
      const odd = rs.filter((x) => x.body % 2 === 1);
      return (
        log.records().every((x) => (x.body as number) % 2 === 0) &&
        jsonEquals(ids(q.map((e) => e.record)), ids(odd))
      );
    },
    options,
  );

  out['as-of'] = await forAllAsync(
    'storage: the cut as of t holds exactly the records stamped at or before t',
    gen.tuple(batch, gen.int(0, 5)),
    async ([rs, t]) => {
      const box = make();
      for (const x of rs) await box.append(x);
      const cut = await box.log(t);
      return jsonEquals(ids(cut.records()), ids(rs.filter((x) => x.stamp <= t)));
    },
    options,
  );

  return out;
}

/** One step of a courier script. */
export type Step =
  | {
      readonly kind: 'send';
      readonly from: string;
      readonly to: string;
      readonly record: Rec<number>;
    }
  | { readonly kind: 'online'; readonly party: string; readonly on: boolean }
  | { readonly kind: 'collect'; readonly party: string };

export const stepGen: Gen<Step> = (r) => {
  const k = r();
  if (k < 0.55)
    return {
      kind: 'send',
      from: gen.pick(PARTIES)(r),
      to: gen.pick(PARTIES)(r),
      record: recordGen(r),
    };
  if (k < 0.8) return { kind: 'online', party: gen.pick(PARTIES)(r), on: r() < 0.5 };
  return { kind: 'collect', party: gen.pick(PARTIES)(r) };
};

/** What a courier world must offer the laws: a courier per party and a way to take a party off line. */
export interface CourierWorld {
  courier(party: string): CourierBox;
  setOnline(party: string, on: boolean): void;
}

/**
 * The courier laws. `makeWorld` builds a fresh world. Delivery equivalence (K2): after any script of
 * sends, outages and collections, once everyone is back online and collects, each party holds exactly
 * the records that were accepted for it, whatever the path (direct or mailbox).
 */
export async function courierConformance(
  makeWorld: () => CourierWorld,
  options: AsyncOptions = {},
): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  out['delivery'] = await forAllAsync(
    'courier: every accepted send arrives exactly once, by either path (K2)',
    gen.array(stepGen, 16),
    async (script) => {
      const world = makeWorld();
      const couriers = new Map(PARTIES.map((p) => [p, world.courier(p)] as const));
      const online = new Map<string, boolean>(PARTIES.map((p) => [p, true]));
      const expected = new Map<string, string[]>(PARTIES.map((p) => [p, []]));
      const got = new Map<string, string[]>(PARTIES.map((p) => [p, []]));
      const take = async (p: string) => {
        for (const x of await (couriers.get(p) as CourierBox).collect()) got.get(p)?.push(x.id);
      };
      for (const s of script) {
        if (s.kind === 'online') {
          world.setOnline(s.party, s.on);
          online.set(s.party, s.on);
        } else if (s.kind === 'collect') {
          await take(s.party);
        } else if (online.get(s.from)) {
          await (couriers.get(s.from) as CourierBox).send(s.to, s.record);
          expected.get(s.to)?.push(s.record.id);
        }
      }
      for (const p of PARTIES) world.setOnline(p, true);
      for (const p of PARTIES) await take(p);
      return PARTIES.every((p) =>
        jsonEquals([...(got.get(p) ?? [])].sort(), [...(expected.get(p) ?? [])].sort()),
      );
    },
    options,
  );

  out['offline-sender'] = await forAllAsync(
    'courier: a party that is off line cannot send',
    recordGen,
    async (x) => {
      const world = makeWorld();
      const a = world.courier('voter-a');
      world.courier('voter-b');
      world.setOnline('voter-a', false);
      try {
        await a.send('voter-b', x);
        return false;
      } catch {
        return true;
      }
    },
    options,
  );
  return out;
}
