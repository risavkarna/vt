/**
 * What agreement alone costs a write (question 1 of the Sereus review, 24 December 2026):
 *
 *   npx tsx scripts/agreement-bench.ts --arm receipts --rtt 100 --writers 4 --rows 10
 *
 * Four Optimystic nodes (`createLibp2pNode`, all serving, cohort of four) in one process. Every
 * connection runs through a proxy that holds each byte for half the round trip each way. The nodes,
 * connections, rows, signatures, signature checks and the number of copies a write waits for (three
 * of four, the writer's included) are the same in every arm. The arms differ in how a row is written:
 *
 * - `shared`: Optimystic's `Diary`, its append-only collection, one that all writers append to.
 * - `own`: the same, one `Diary` per writer, so no two writers want the same position.
 * - `rounds`: agreement at its least, written here: three of four sign a promise for the writer's
 *   next position, then the row and the promises go out and three of four store it.
 * - `receipts`: the row goes out, and three of four check and store it. Nothing is agreed.
 *
 * `shared` less `own` is contention. `rounds` less `receipts` is agreement. `own` less `rounds` is
 * what Optimystic does beyond two bare rounds: its log blocks, its pend and commit phases, its reads.
 * A row's check here is its signature; in `shared` and `own` the writer's node checks it, since
 * 1.32.0 members do not check a row at pend.
 *
 * Each writer writes its rows one after another; writers run at once. Prints one line of JSON.
 * A benchmark script, not a test. Storage is in memory, so no disk is measured.
 *
 * @module
 */

import { createServer, connect, type AddressInfo, type Server, type Socket } from 'node:net';
import { performance } from 'node:perf_hooks';
import { parseArgs } from 'node:util';

import { bytesToHex, generateSigningKey, hexToBytes, sign, signingPublicKey } from '@cosys/crypto';
import { multiaddr } from '@multiformats/multiaddr';
import { Diary } from '@optimystic/db-core';
import { createLibp2pNode, createNodeNetworkTransactor } from '@optimystic/db-p2p';

import { verifyEd25519 } from '../src/ed25519';
import { sha256 } from '../src/records';

const { values } = parseArgs({
  options: {
    arm: { type: 'string', default: 'receipts' },
    rtt: { type: 'string', default: '0' },
    writers: { type: 'string', default: '1' },
    rows: { type: 'string', default: '10' },
    /** The size of a row's body in bytes: about a vote block of three. */
    bytes: { type: 'string', default: '1000' },
  },
});
const ARM = values.arm as 'shared' | 'own' | 'rounds' | 'receipts';
const RTT = Number(values.rtt);
const WRITERS = Number(values.writers);
const ROWS = Number(values.rows);
const NODES = 4;
const NEED = 3;
const WARM = 3;
const PROTOCOL = '/vt-agreement-bench/1';
const NETWORK = 'agreement-bench';

interface Row {
  readonly id: string;
  readonly author: string;
  readonly body: string;
  readonly sig: string;
}
interface Stream extends AsyncIterable<Uint8Array | { subarray(): Uint8Array }> {
  send(data: Uint8Array): boolean;
  close(): Promise<void>;
  abort(err: Error): void;
}
type Real = Awaited<ReturnType<typeof createLibp2pNode>>;

const utf8 = new TextEncoder();
let wire = 0;

/** A proxy to `port` that delays every byte by half a round trip each way, in order. */
async function delayed(port: () => number): Promise<{ port: number; server: Server }> {
  const pipe = (from: Socket, to: Socket): void => {
    from.on('data', (d) => {
      wire += d.length;
      if (RTT === 0) to.write(d);
      else setTimeout(() => to.destroyed || to.write(d), RTT / 2);
    });
    from.on('close', () => setTimeout(() => to.destroy(), RTT / 2));
    from.on('error', () => to.destroy());
  };
  const server = createServer((a) => {
    const b = connect(port(), '127.0.0.1');
    a.setNoDelay(true);
    b.setNoDelay(true);
    pipe(a, b);
    pipe(b, a);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { port: (server.address() as AddressInfo).port, server };
}

async function read(s: Stream): Promise<string> {
  const parts: Buffer[] = [];
  for await (const c of s) parts.push(Buffer.from(c instanceof Uint8Array ? c : c.subarray()));
  return Buffer.concat(parts).toString('utf8');
}

class Party {
  readonly secret = generateSigningKey();
  readonly key = bytesToHex(signingPublicKey(this.secret));
  /** Rows this party stores, by id. */
  readonly rows = new Map<string, Row>();
  /** The promise this party gave for a position of a log. */
  readonly promised = new Map<string, string>();
  constructor(readonly node: Real) {}

  row(n: number): Row {
    const body = JSON.stringify({ n, by: this.key, pad: 'x'.repeat(Number(values.bytes)) });
    const id = sha256(body);
    return { id, author: this.key, body, sig: bytesToHex(sign(utf8.encode(id), this.secret)) };
  }
  signed(text: string): string {
    return bytesToHex(sign(utf8.encode(text), this.secret));
  }
  /** What a peer asks of this party: a promise, or to store a row, checked first either way. */
  answer(q: { op: string; pos?: string; id?: string; row?: Row; by?: [string, string][] }): object {
    if (q.op === 'promise') {
      const had = this.promised.get(String(q.pos));
      if (had !== undefined && had !== q.id) return { ok: false };
      this.promised.set(String(q.pos), String(q.id));
      return { ok: true, key: this.key, sig: this.signed(`${String(q.pos)} ${String(q.id)}`) };
    }
    const r = q.row as Row;
    if (!sound(r)) return { ok: false };
    if (q.op === 'commit') {
      const good = (q.by ?? []).filter(([k, s]) => checks(k, `${String(q.pos)} ${r.id}`, s));
      if (new Set(good.map(([k]) => k)).size < NEED) return { ok: false };
    }
    this.rows.set(r.id, r);
    // The receipt is signed, so a writer can show who holds the row.
    return { ok: true, key: this.key, sig: this.signed(`held ${r.id}`) };
  }
}

const checks = (key: string, text: string, sig: string): boolean =>
  verifyEd25519(hexToBytes(sig), utf8.encode(text), hexToBytes(key));
const sound = (r: Row): boolean => sha256(r.body) === r.id && checks(r.author, r.id, r.sig);

type Reply = { ok: boolean; key: string; sig: string };

async function main(): Promise<void> {
  const servers: Server[] = [];
  const parties: Party[] = [];
  const proxies = new Set<number>();
  for (let i = 0; i < NODES; i++) {
    let real = 0;
    const p = await delayed(() => real);
    servers.push(p.server);
    proxies.add(p.port);
    // The node announces only its proxy, so no peer learns the way around the delay.
    const node = await createLibp2pNode({
      networkName: NETWORK,
      bootstrapNodes: i === 0 ? [] : [addressOf(parties[0] as Party)],
      listenAddrs: ['/ip4/127.0.0.1/tcp/0'],
      announceAddrs: [`/ip4/127.0.0.1/tcp/${String(p.port)}`],
      clusterSize: NODES,
      clusterPolicy: { assumedClusterSize: NODES },
      fretProfile: 'core',
      ...(RTT > 0 ? { linkRoundTripMs: RTT } : {}),
    } as unknown as Parameters<typeof createLibp2pNode>[0]);
    real = portOf(String((node as unknown as Listening).components.transportManager.getAddrs()[0]));
    parties.push(new Party(node));
  }
  // Every pair is connected before anything is timed.
  for (const a of parties)
    for (const b of parties) if (a !== b) await a.node.dial(multiaddr(addressOf(b)) as never);
  for (const p of parties)
    await p.node.handle(PROTOCOL, (async (s: Stream) => {
      const q = JSON.parse(await read(s)) as Parameters<Party['answer']>[0];
      s.send(utf8.encode(JSON.stringify(p.answer(q))));
      await s.close();
    }) as never);
  await new Promise((r) => setTimeout(r, 3000 + 10 * RTT));

  /** Asks the other three at once; answers as soon as enough said yes, this party's own included. */
  const ask = async (from: Party, q: Parameters<Party['answer']>[0]): Promise<Reply[]> => {
    const yes: Reply[] = [];
    const mine = from.answer(q) as Reply;
    if (mine.ok) yes.push(mine);
    let settled = 0;
    await new Promise<void>((done, fail) => {
      for (const to of parties) {
        if (to === from) continue;
        void (async () => {
          const s = (await from.node.dialProtocol(to.node.peerId, PROTOCOL)) as unknown as Stream;
          s.send(utf8.encode(JSON.stringify(q)));
          await s.close();
          const a = JSON.parse(await read(s)) as Reply;
          if (a.ok) yes.push(a);
        })()
          .catch(() => undefined)
          .finally(() => {
            settled++;
            if (yes.length >= NEED) done();
            else if (settled === NODES - 1) fail(new Error('too few answers'));
          });
      }
    });
    return yes.slice(0, NEED);
  };

  const diaries = new Map<Party, Diary<Row>>();
  const writers = parties.slice(0, WRITERS);
  if (ARM === 'shared' || ARM === 'own')
    for (const [i, p] of parties.entries()) {
      const n = p.node as unknown as Parameters<typeof createNodeNetworkTransactor>[0] & {
        hlcClock: never;
        blockChangeNotifier: never;
        peerId: never;
      };
      const net = createNodeNetworkTransactor({
        peerId: n.peerId,
        keyNetwork: n.keyNetwork,
        coordinatedRepo: n.coordinatedRepo,
        storageRepo: n.storageRepo,
        protocolPrefix: `/optimystic/${NETWORK}`,
        linkDeadlines: n.linkDeadlines,
        localChangeNotifier: n.blockChangeNotifier,
        clock: n.hlcClock,
      } as Parameters<typeof createNodeNetworkTransactor>[0]);
      diaries.set(
        p,
        await Diary.createOrOpen<Row>(net, ARM === 'own' ? `log-${String(i)}` : 'log'),
      );
      // The log exists before anything is timed, so no row pays for creating it.
      if (ARM === 'own' ? i < WRITERS : i === 0) await diaries.get(p)?.append(p.row(-1));
      else await diaries.get(p)?.update();
    }

  const write = async (p: Party, k: number, row: Row): Promise<void> => {
    if (!sound(row)) throw new Error('unsound');
    if (ARM === 'receipts') {
      for (const r of await ask(p, { op: 'store', row }))
        if (!checks(r.key, `held ${row.id}`, r.sig)) throw new Error('bad receipt');
    } else if (ARM === 'rounds') {
      const pos = `${p.key}/${String(k)}`;
      const by = (await ask(p, { op: 'promise', pos, id: row.id })).map((r) => [r.key, r.sig]);
      for (const r of await ask(p, { op: 'commit', pos, row, by: by as [string, string][] }))
        if (!checks(r.key, `held ${row.id}`, r.sig)) throw new Error('bad receipt');
    } else await diaries.get(p)?.append(row);
  };

  // Untimed first rows open the streams and fill the caches every arm uses.
  await Promise.all(
    writers.map(async (p, i) => {
      for (let k = 0; k < WARM; k++) await write(p, -1 - k, p.row(-100 - k - i * WARM));
    }),
  );
  // One bare request to one peer: what a round of any arm is made of.
  const links: number[] = [];
  for (let k = 0; k < 7; k++) {
    const t = performance.now();
    const [a, b] = parties as [Party, Party];
    const s = (await a.node.dialProtocol(b.node.peerId, PROTOCOL)) as unknown as Stream;
    s.send(utf8.encode(JSON.stringify({ op: 'promise', pos: `link/${String(k)}`, id: 'x' })));
    await s.close();
    await read(s);
    links.push(performance.now() - t);
  }
  links.sort((x, y) => x - y);
  // A connection made past a proxy would skip the delay and spoil the run.
  for (const p of parties)
    for (const c of p.node.getConnections())
      if (c.direction === 'outbound' && !proxies.has(portOf(String(c.remoteAddr))))
        throw new Error(`a connection skips the delay: ${String(c.remoteAddr)}`);

  const waits: number[] = [];
  let failed = 0;
  let why = '';
  const sentBefore = wire;
  const t0 = performance.now();
  const wrote: Row[] = [];
  await Promise.all(
    writers.map(async (p) => {
      for (let k = 0; k < ROWS; k++) {
        const row = p.row(k);
        const t = performance.now();
        try {
          await write(p, k, row);
          waits.push(performance.now() - t);
          wrote.push(row);
        } catch (e) {
          failed++;
          why ||= String(e).slice(0, 200);
        }
      }
    }),
  );
  const elapsed = performance.now() - t0;
  const bytes = wire - sentBefore;

  // Nothing is claimed that is not there: each written row is read back from a node that did not write it.
  await new Promise((r) => setTimeout(r, 200 + 2 * RTT));
  let held = 0;
  if (ARM === 'shared' || ARM === 'own') {
    const seen = new Set<string>();
    const reader = parties[NODES - 1] as Party;
    const n = reader.node as unknown as Parameters<typeof createNodeNetworkTransactor>[0];
    const net = createNodeNetworkTransactor({
      peerId: n.peerId,
      keyNetwork: n.keyNetwork,
      coordinatedRepo: n.coordinatedRepo,
      storageRepo: n.storageRepo,
      protocolPrefix: `/optimystic/${NETWORK}`,
      linkDeadlines: n.linkDeadlines,
    } as Parameters<typeof createNodeNetworkTransactor>[0]);
    for (const id of ARM === 'own' ? writers.map((_, i) => `log-${String(i)}`) : ['log']) {
      const d = await Diary.open<Row>(net, id);
      if (d) for await (const r of d.select()) seen.add(r.id);
    }
    held = wrote.filter((r) => seen.has(r.id)).length;
  } else held = wrote.filter((r) => parties.filter((p) => p.rows.has(r.id)).length >= NEED).length;

  waits.sort((a, b) => a - b);
  const at = (q: number): number =>
    Math.round((waits[Math.min(waits.length - 1, Math.floor(q * waits.length))] ?? NaN) * 10) / 10;
  console.log(
    JSON.stringify({
      arm: ARM,
      rtt: RTT,
      writers: WRITERS,
      rows: waits.length,
      failed,
      held,
      requestMs: Math.round((links[3] ?? NaN) * 10) / 10,
      meanMs: Math.round((waits.reduce((a, b) => a + b, 0) / waits.length) * 10) / 10,
      medianMs: at(0.5),
      p95Ms: at(0.95),
      maxMs: at(1),
      rowsPerSecond: Math.round((waits.length / elapsed) * 1e5) / 100,
      kbPerRow: Math.round(bytes / 102.4 / Math.max(1, waits.length)) / 10,
      connections: parties.map((p) => p.node.getConnections().length),
      ...(why ? { why } : {}),
    }),
  );
  process.exit(0);
}

interface Listening {
  readonly components: { readonly transportManager: { getAddrs(): unknown[] } };
}
const portOf = (addr: string): number => Number(/tcp\/(\d+)/.exec(addr)?.[1]);
const addressOf = (p: Party): string => String(p.node.getMultiaddrs()[0]);

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
