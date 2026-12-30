/**
 * Runs of vt's own code, written as traces for the models in `spec/spock/`: every line is a step the
 * code took and what it held afterwards. `scripts/spock-check.mjs` asks Spock whether each run is a
 * behaviour of its model.
 *
 * - `door`: signed records handed to two real doors in seeded orders, with repeats (`src/door.ts`).
 * - `counting`: witness stamps of two blocks that share a voter, counted by `judgeBlocks`, then
 *   under a list the officers sealed from other stamps, by `soundIn`.
 * - `seals`: three officers and a reader signing and passing result seals, read by `sealedList`.
 *
 * Usage: tsx scripts/spock-traces.ts <directory> [runs of each]
 *
 * @module
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { PenLog, type Rec } from '@cosys/meta';

import { openSqliteStorage } from '../src/boxes/sqlite';
import { sharedRegistry } from '../src/concepts';
import { Door } from '../src/door';
import { signResult, tally, type BlockBody, type Tally } from '../src/election/count';
import { judgeBlocks, sealedList, soundIn, type SealedList } from '../src/election/countable';
import { createElection } from '../src/election/election';
import { sealVote } from '../src/election/keys';
import { blockRecord, consentRecord } from '../src/election/pool';
import { stamp, stampBlock } from '../src/election/witness';
import { Directory, Signer } from '../src/signing';
import { EID, ELECTION, GROUP, HOLDERS, e, registered } from '../test/support/election';
import { formed } from '../test/support/formed';

const [, , out = '.', runs = '20'] = process.argv;
mkdirSync(out, { recursive: true });

/** Mulberry32: a run is its seed. */
const random = (seed: number) => {
  let a = seed;
  return (below: number): number => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * below);
  };
};

type Line = { action?: string; args?: unknown[]; state: Record<string, unknown> };
const save = (name: string, seed: number, lines: readonly Line[]): void =>
  writeFileSync(
    join(out, `${name}-${seed}.jsonl`),
    lines.map((l) => JSON.stringify(l)).join('\n') + '\n',
  );

const block = (voters: readonly string[], at: number): Rec<BlockBody> =>
  blockRecord(
    EID,
    'chair',
    formed(
      voters.map((voter) => ({ vote: sealVote(GROUP, EID, 'chair', 'asha'), voter })),
      voters[0] as string,
      at,
    ),
  ) as Rec<BlockBody>;

async function door(seed: number): Promise<void> {
  const rand = random(seed);
  const directory = new Directory();
  const signer = (name: string): Signer => {
    const s = new Signer(name, 'person');
    directory.add(name, s.key, 'person');
    return s;
  };
  const [o1, v1, v2] = [signer('o1'), signer('v1'), signer('v2')];
  const b = v1.sign(block(['v1', 'v2', 'v3'], 22)) as Rec<BlockBody>;
  const rows: Rec[] = [
    o1.sign(e),
    b,
    v1.sign(consentRecord(b, 'v1', 'v1', 22)),
    v2.sign(consentRecord(b, 'v2', 'v2', 22)),
    o1.sign(createElection('o1', 2, { ...ELECTION, title: 'Board 2028' })),
  ];
  const row = new Map(rows.map((r, i) => [r.id, i + 1]));
  const machines = ['a', 'b'].map((name) => {
    const store = openSqliteStorage(':memory:');
    return { name, store, door: new Door(store.box, { concepts: sharedRegistry(), directory }) };
  });
  const written = new Set<number>();
  const numbers = (rs: readonly Rec[]): number[] =>
    rs.map((r) => row.get(r.id) as number).sort((x, y) => x - y);
  const state = async (): Promise<Record<string, unknown>> => ({
    written: [...written].sort((x, y) => x - y),
    held: await Promise.all(
      machines.map(async (m) => [m.name, numbers(await m.store.box.log())] as const),
    ),
    waiting: machines.map((m) => [m.name, numbers(m.door.pending())] as const),
  });
  const lines: Line[] = [{ state: await state() }];
  // Machine a writes, parents first, while b is handed what is written in any order, with repeats.
  for (let turn = 0; turn < 40; turn++) {
    const next = written.size + 1;
    const write = next <= 5 && rand(4) === 0;
    if (!write && written.size === 0) continue;
    const m = write ? machines[0]! : machines[rand(2)]!;
    const r = write ? next : rand(written.size) + 1;
    await m.door.arrive(rows[r - 1] as Rec);
    written.add(r);
    lines.push({ action: write ? 'write' : 'deliver', args: [m.name, r], state: await state() });
  }
  machines.forEach((m) => m.store.close());
  save('door', seed, lines);
}

/** The polls closed and the key released, so a tally can be signed. */
const CLOSED = ((): PenLog => {
  let log = registered(['v1', 'v2', 'v3', 'v4', 'v5']).appendAll(
    ['t1', 't2'].map((t) => stamp(t, EID, 'polls_closed', 30)),
  );
  for (const h of HOLDERS.slice(0, 2)) log = log.append(h.release(log, 30));
  return log;
})();
const ROLL = ['v1', 'v2', 'v3', 'v4', 'v5'];

function counting(seed: number): void {
  const rand = random(seed);
  // The model orders the blocks by number where their times tie, as the code does by id.
  const [one, two] = [block(['v1', 'v2', 'v3'], 22), block(['v3', 'v4', 'v5'], 22)].sort((x, y) =>
    x.id < y.id ? -1 : 1,
  ) as [Rec<BlockBody>, Rec<BlockBody>];
  const blocks = [one, two];
  const number = (id: string): number => blocks.findIndex((b) => b.id === id) + 1;
  // Model times 1, 2 and 3 are 22, 25 and 30; casting closes at 30.
  const times = [22, 25, 30];
  const base = CLOSED.appendAll(
    blocks.flatMap((b) => [b, ...b.body.voters.map((v) => consentRecord(b, v, v, 22))]),
  );
  const stamps = ['1', '2', '3'].flatMap((w) =>
    blocks.map((b) => {
      const t = rand(3);
      return {
        w: `w${w}`,
        b: number(b.id),
        at: t + 1,
        record: stampBlock(`t${w}`, b.id, times[t]!) as Rec,
      };
    }),
  );
  let log = base;
  const held = new Set<(typeof stamps)[number]>();
  const state = (): Record<string, unknown> => {
    const list = sealedList(log, ELECTION, EID);
    const judged = list
      ? soundIn(list, log, ELECTION, EID)
      : judgeBlocks(log, ELECTION, EID, ELECTION.castingCloses);
    const counted = judged.filter((j) => j.state === 'counts').map((j) => number(j.block.id));
    return {
      held: [...held].map((s) => ({ by: s.w, of: s.b, at: s.at })),
      sealed: list ? { Some: list.blocks.map(number).sort() } : 'None',
      counted: counted.sort(),
    };
  };
  const lines: Line[] = [{ state: state() }];
  const sealAt = rand(12);
  for (let turn = 0; turn < 12; turn++) {
    if (turn === sealAt) {
      // The officers counted from whatever stamps had reached them.
      const seen = base.appendAll(stamps.filter(() => rand(3) > 0).map((s) => s.record));
      const t = tally(seen, ELECTION, EID, ROLL) as Tally;
      log = log.appendAll(['o1', 'o2'].map((o) => signResult(o, ELECTION, EID, t, 31)));
      lines.push({ action: 'seal', args: [], state: state() });
    }
    const s = stamps[rand(stamps.length)]!;
    held.add(s);
    if (!log.get(s.record.id)) log = log.append(s.record);
    lines.push({ action: 'receive', args: [s.w, s.b], state: state() });
  }
  save('counting', seed, lines);
}

function seals(seed: number): void {
  const rand = random(seed);
  const a = block(['v1', 'v2', 'v3'], 22);
  const b = block(['v4', 'v5'], 22);
  const stampsOf = (x: Rec): Rec[] => ['t1', 't2'].map((t) => stampBlock(t, x.id, 22) as Rec);
  const first = CLOSED.append(a).appendAll(stampsOf(a));
  const tallies = [
    ['la', tally(first, ELECTION, EID, ROLL) as Tally],
    ['lb', tally(first.append(b).appendAll(stampsOf(b)), ELECTION, EID, ROLL) as Tally],
  ] as const;
  const name = (list: SealedList): string =>
    JSON.stringify(list.blocks) === JSON.stringify(tallies[0][1].blocks) ? 'la' : 'lb';
  const peers = ['o1', 'o2', 'o3', 'reader'].map((p) => ({ p, log: CLOSED }));
  const signed = new Map<string, { by: string; list: string; record: Rec }>();
  const holds = (log: PenLog) => [...signed.values()].filter((s) => log.get(s.record.id));
  const state = (): Record<string, unknown> => ({
    held: peers.map((x) => [x.p, holds(x.log).map((s) => [s.by, s.list])]),
    sealed: peers.map((x) => {
      const list = sealedList(x.log, ELECTION, EID);
      return [x.p, list ? { Some: name(list) } : 'None'];
    }),
  });
  const lines: Line[] = [{ state: state() }];
  for (let turn = 0; turn < 40; turn++) {
    const from = peers[rand(4)]!;
    if (rand(3) === 0 && from.p !== 'reader') {
      const [list, t] = tallies[rand(2)]!;
      const record = signResult(from.p, ELECTION, EID, t, 31) as Rec;
      // `publish` signs nothing over a list its peer holds a quorum for, and nothing twice.
      const had = holds(from.log);
      const full = tallies.some(([l]) => had.filter((s) => s.list === l).length >= 2);
      if (full || from.log.get(record.id)) continue;
      signed.set(record.id, { by: from.p, list, record });
      from.log = from.log.append(record);
      lines.push({ action: 'sign', args: [from.p, list], state: state() });
    } else {
      const to = peers[rand(4)]!;
      const news = holds(from.log).filter((s) => !to.log.get(s.record.id));
      if (news.length === 0) continue;
      to.log = to.log.append(news[rand(news.length)]!.record);
      lines.push({ action: 'pass', args: [from.p, to.p], state: state() });
    }
  }
  save('seals', seed, lines);
}

for (let seed = 1; seed <= Number(runs); seed++) {
  await door(seed);
  counting(seed);
  seals(seed);
}
