/**
 * How many voters join over the network before the machine runs out:
 *
 *   npx tsx scripts/network-bench.ts --mode procs --max 512 --budget-mb 6000
 *   npx tsx scripts/network-bench.ts --mode inproc --max 4096 --budget-mb 6000
 *
 * A loopback relay runs as its own process, and every daemon reaches the others through it over
 * TCP. With `--mode procs` each daemon (the officer and every voter) is its own `vt <role> start`
 * process, called over its control port as a person's command line would; with `--mode inproc`
 * the daemons share this process and still talk only through the relay. The officer founds a
 * network, creates an election and opens intake; each voter then joins with the one voter code,
 * registers, runs the association ceremony and is approved, one after another, as `join-bench.ts`
 * does. It stops at `--max` voters, when the resident memory of everything it started passes
 * `--budget-mb`, or at the first failed step, and prints a line at each power of two (and every `--every` voters), with the milliseconds a voter each verb took.
 *
 * It covers joining and registration, the phase that grows with the voter count. With `--vote`,
 * two keyholders run the key ceremony before voters join, and once voting opens each registered
 * voter comes back online, casts and sends, four at a time through each officer so a pool forms;
 * it prints each window's voters a second and the median, 95th percentile and longest wait one
 * voter had from coming online to its vote being sent, then the same over the whole vote and the
 * processor time each process used.
 *
 * `--group` sets how many voters come online together through each officer: `--group 256` is voting
 * opening with a crowd at the door. `--spread-ms` has each group's voters arrive evenly over that
 * time, as voters do through a day, and `--votes` stops after that many voters have voted.
 * A benchmark script, not a test.
 *
 * @module
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { bytesToHex } from '@cosys/crypto';

import { openCosysStorage } from '../src/boxes/stacks';
import { runCli, type Caller } from '../src/cli/cli';
import { sharedRegistry } from '../src/concepts';
import { STORE_FILE, type Role } from '../src/ctl/protocol';
import { handle } from '../src/daemon/peer';
import { runDaemon, type Daemon } from '../src/daemon/main';
import { POOL_MIN } from '../src/election/count';
import { userIdOf } from '../src/governance/found';
import { digestOf } from '../src/governance/join-code';
import { Vault } from '../src/vault';

const { values } = parseArgs({
  options: {
    mode: { type: 'string', default: 'procs' },
    max: { type: 'string', default: '256' },
    'budget-mb': { type: 'string', default: '6000' },
    keep: { type: 'boolean', default: false },
    /** Milliseconds to wait after the last join before stopping, so replication can settle. */
    'settle-ms': { type: 'string', default: '0' },
    offline: { type: 'boolean', default: false },
    'snap-at': { type: 'string', default: '' },
    every: { type: 'string', default: '0' },
    'profile-at': { type: 'string', default: '' },
    inside: { type: 'boolean', default: false },
    officers: { type: 'string', default: '1' },
    /** The other officers go offline once seated, so what a voter takes for many fits in memory. */
    'officers-away': { type: 'boolean', default: false },
    parallel: { type: 'string', default: '1' },
    'officer-procs': { type: 'boolean', default: false },
    /** Keyholders each in their own process too: each holds and checks every vote. */
    'keyholder-procs': { type: 'boolean', default: false },
    vote: { type: 'boolean', default: false },
    /** How long registration runs before voting opens; by default 400 ms a voter and ten minutes. */
    'vote-lead-ms': { type: 'string', default: '' },
    'vote-window-ms': { type: 'string', default: '7200000' },
    /** Voters who come online together through each officer: a pool needs three. */
    group: { type: 'string', default: '4' },
    /** Milliseconds over which each group's voters arrive, evenly; 0 is all at once. */
    'spread-ms': { type: 'string', default: '0' },
    /**
     * Milliseconds from one group's start to the next through each officer, the officers taking turns
     * evenly within it; 0 starts each group as soon as the one before is done. With it, runs with
     * different numbers of officers can bring voters online at one rate.
     */
    'every-ms': { type: 'string', default: '0' },
    /** Milliseconds the relay holds each record and each answer to a send, as a network would. */
    'delay-ms': { type: 'string', default: '0' },
    /** How many of the registered voters vote (0: all). */
    votes: { type: 'string', default: '0' },
    /** A voter's `--pool-quiet-ms`: how long a topic is quiet before its pool closes. */
    'quiet-ms': { type: 'string', default: '1000' },
  },
});
const MODE = values.mode;
if (MODE !== 'procs' && MODE !== 'inproc') throw new Error(`bad mode: ${String(MODE)}`);
const MAX = Number(values.max);
const BUDGET = Number(values['budget-mb']);
/** Each voter's daemon stops once it is registered, as a phone goes offline: only the officer stays up. */
const OFFLINE = values.offline;
/** Voter counts at which the officer process writes a heap snapshot (`--mode procs`). */
const SNAP_AT = new Set(values['snap-at'] ? values['snap-at'].split(',').map(Number) : []);
/** Voter numbers whose whole join is CPU-profiled in this process (`--mode inproc`). */
/** Officers that share intake, each admitting and serving its own voters (`intakeKeyOf`). */
const OFFICERS = Math.max(1, Number(values.officers));
/** Voters joining at once. */
const PARALLEL = Math.max(1, Number(values.parallel));
/** Officers each in its own process, voters in this one: officers then use their own cores. */
const OFFICER_PROCS = values['officer-procs'] === true;
/** Keyholders' work grows with the votes cast, and in this process every voter waits behind it. */
const KEYHOLDER_PROCS = values['keyholder-procs'] === true;
/** Also charge the time a verb reports as its own, beside the whole call's. */
const INSIDE = values.inside === true;
const PROFILE_AT = new Set(values['profile-at'] ? values['profile-at'].split(',').map(Number) : []);
/** Also print a line every this many voters (0: powers of two only). */
const EVERY = Number(values.every);
/** Voters cast and send once voting opens (`--vote`). */
const VOTE = values.vote === true;
const POOL_GROUP = Math.max(3, Number(values.group));
/** How long after a group's first vote is sent the next group waits for the rest of it. */
const STRAGGLER_MS = 5_000;
const SPREAD_MS = Number(values['spread-ms']);
const EVERY_MS = Number(values['every-ms']);
const VOTES = Number(values.votes);
const VT_DIR = fileURLToPath(new URL('../', import.meta.url));
const PARTY = 'cosys-net-bench';
const base = process.env.TMPDIR ?? '/tmp';
const root = mkdtempSync(join(base, 'vt-net-'));
const run = join(root, 'run', PARTY);
mkdirSync(run, { recursive: true, mode: 0o700 });
mkdirSync(join(root, 'secrets'), { mode: 0o700 });

interface Proc {
  readonly child: ChildProcess;
  out: string;
}
const procs = new Map<string, Proc>();
const daemons = new Map<string, Daemon>();

const env = (): NodeJS.ProcessEnv => {
  const e: NodeJS.ProcessEnv = { ...process.env, FORCE_COLOR: '0' };
  delete e['NODE_OPTIONS'];
  delete e['VT_PEER'];
  return e;
};

function launch(label: string, args: readonly string[], node: readonly string[] = []): Proc {
  const child = spawn(process.execPath, [...node, '--import', 'tsx', ...args], {
    cwd: VT_DIR,
    env: env(),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const p: Proc = { child, out: '' };
  child.stdout?.setEncoding('utf8').on('data', (d: string) => (p.out += d));
  child.stderr?.resume();
  procs.set(label, p);
  return p;
}

async function until(test: () => boolean, ms: number, what: string): Promise<void> {
  const end = Date.now() + ms;
  while (!test()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

/** Resident memory in MB of a process, from `/proc` (Linux). */
function rssOf(pid: number | undefined): number {
  if (pid === undefined) return 0;
  try {
    const m = /VmRSS:\s+(\d+) kB/.exec(readFileSync(`/proc/${pid}/status`, 'utf8'));
    return m ? Number(m[1]) / 1024 : 0;
  } catch {
    return 0;
  }
}
/** Processor seconds a process has used, from `/proc` (Linux, 100 ticks a second). */
function cpuOf(pid: number | undefined): number {
  if (pid === undefined) return 0;
  try {
    const stat = readFileSync(`/proc/${String(pid)}/stat`, 'utf8');
    // The fields after the command's closing bracket: user and system time are the 12th and 13th.
    const f = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    return (Number(f[11]) + Number(f[12])) / 100;
  } catch {
    return 0;
  }
}
/** Processor seconds so far, by process: this one, the relay and every daemon with its own. */
const cpuNow = (): Map<string, number> =>
  new Map([
    ['bench', cpuOf(process.pid)],
    ...[...procs].map(([label, p]) => [label, cpuOf(p.child.pid)] as [string, number]),
  ]);
const totalRss = (): number =>
  rssOf(process.pid) + [...procs.values()].reduce((t, p) => t + rssOf(p.child.pid), 0);
const officerRss = (): number =>
  MODE === 'procs' || OFFICER_PROCS ? rssOf(procs.get('officer')?.child.pid) : rssOf(process.pid);

const relayEnv = join(root, 'relay.env');
async function startRelay(): Promise<void> {
  const relay = launch('relay', ['src/relay/main.ts', '--key-file', join(root, 'relay.key'), '--delay-ms', String(values['delay-ms'])]);
  await until(() => relay.out.includes('RELAY_READY'), 60_000, 'the relay');
  const line = relay.out.split('\n').find((l) => l.startsWith('RELAY_MULTIADDR='));
  writeFileSync(relayEnv, `${String(line)}\n`, { mode: 0o600 });
}

const dirOf = (label: string): string => join(run, label);

async function boot(role: Role, label: string): Promise<void> {
  const dir = dirOf(label);
  if (
    MODE === 'procs' ||
    (OFFICER_PROCS && role === 'officer') ||
    (KEYHOLDER_PROCS && role === 'keyholder')
  ) {
    const p = launch(
      label,
      role === 'keyholder' && MODE === 'inproc'
        ? ['scripts/bench-daemon.ts', role, label, PARTY, dir, relayEnv]
        : [
            'src/bin/vt.ts',
            role,
            'start',
            '--state',
            dir,
            '--relay',
            relayEnv,
            '--party',
            PARTY,
            ...(role === 'officer' ? ['--accept-token-attestations'] : []),
          ],
      role !== 'voter'
        ? [
            '--heapsnapshot-signal=SIGUSR2',
            `--diagnostic-dir=${join(root, 'snaps')}`,
            // An officer's or keyholder's whole run, profiled, written when it exits.
            ...(process.env.OFFICER_CPU_PROF
              ? ['--cpu-prof', `--cpu-prof-dir=${process.env.OFFICER_CPU_PROF}`]
              : []),
          ]
        : [],
    );
    let code: number | null = null;
    p.child.once('exit', (c) => (code = c ?? 1));
    await until(
      () =>
        code !== null || (existsSync(join(dir, 'ctl.port')) && /^VT-DAEMON-READY /m.test(p.out)),
      60_000,
      `${label} to boot`,
    );
    if (code !== null) throw new Error(`${label} exited ${String(code)}`);
    return;
  }
  // A daemon that cannot reach the relay within its ten seconds tries again, as a phone would: the
  // laptop is shared, and one slow start ended a run (2026-12-18).
  let d: Daemon | null = null;
  for (let attempt = 0; attempt < 3 && !d; attempt++) {
    d =
      (await runDaemon(
        {
          role,
          label,
          party: PARTY,
          peerDir: dir,
          relayEnv,
          posture: 'test',
          acceptTokenAttestations: true,
          relayReadyMs: 10_000,
        },
        { out: () => {}, exit: () => {} },
      )) ?? null;
  }
  if (!d) throw new Error(`${label} did not boot`);
  daemons.set(dir, d);
}

const inproc: Caller = async (dir, role, verb, args) => {
  const d = daemons.get(dir);
  if (!d) throw new Error(`no daemon at ${dir}`);
  return handle(d.peer, d.registry, role, verb, args);
};

type Answer = Record<string, unknown>;
/** Milliseconds spent in each `<role> <verb>` (and `boot`) since the last printed line. */
const spent = new Map<string, number>();
const charge = (what: string, t0: number): void =>
  void spent.set(what, (spent.get(what) ?? 0) + performance.now() - t0);

async function cli(role: Role, label: string, verb: string, ...flags: string[]): Promise<Answer> {
  const t0 = performance.now();
  try {
    const out = await cliOnce(role, label, verb, ...flags);
    // A verb that reports its own time: the rest of the call is the CLI and the control path.
    if (typeof out.ms === 'number' && INSIDE)
      charge(`${role} ${verb} (in verb)`, performance.now() - out.ms);
    return out;
  } finally {
    charge(`${role} ${verb}`, t0);
  }
}

async function cliOnce(
  role: Role,
  label: string,
  verb: string,
  ...flags: string[]
): Promise<Answer> {
  let out = '';
  let err = '';
  const exit = await runCli(
    [role, verb, '--peer', dirOf(label), ...flags, '--json'],
    { out: (t) => void (out += t), err: (t) => void (err += t) },
    daemons.has(dirOf(label)) ? { call: inproc } : {},
  );
  if (exit !== 0)
    throw new Error(`${role} ${label} ${verb}: exit ${String(exit)} ${err.trim()} ${out.trim()}`);
  const line = out.trim().split('\n').pop() ?? '{}';
  return ((JSON.parse(line) as { result?: Answer }).result ?? {}) as Answer;
}

const file = (name: string, text: string): string => {
  const path = join(root, 'secrets', name);
  writeFileSync(path, `${text}\n`, { mode: 0o600 });
  return path;
};

/** Starts the CPU profiler; the function it answers stops it and writes the profile. */
async function startProfile(): Promise<(at: number) => Promise<void>> {
  const { Session } = await import('node:inspector/promises');
  const session = new Session();
  session.connect();
  await session.post('Profiler.enable');
  await session.post('Profiler.setSamplingInterval', { interval: 200 });
  await session.post('Profiler.start');
  return async (at) => {
    const { profile } = await session.post('Profiler.stop');
    const to = join(process.env.SNAP_DIR ?? base, `join-${String(at)}.cpuprofile`);
    writeFileSync(to, JSON.stringify(profile));
    session.disconnect();
    console.log(`         join ${String(at)} profiled: ${to}`);
  };
}

/** Stops one voter's daemon and waits for it to exit. */
async function stopVoter(label: string): Promise<void> {
  const p = procs.get(label);
  if (p) {
    const gone = new Promise((r) => p.child.once('exit', r));
    p.child.kill('SIGTERM');
    await gone;
    procs.delete(label);
    return;
  }
  const d = daemons.get(dirOf(label));
  if (d) {
    await d.stop('bench');
    daemons.delete(dirOf(label));
  }
}

/** Has the officer process write a heap snapshot, and waits until the file stops growing. */
async function snapshot(at: number): Promise<void> {
  const dir = join(root, 'snaps');
  const { readdirSync, statSync, renameSync } = await import('node:fs');
  const before = new Set(readdirSync(dir));
  procs.get('officer')?.child.kill('SIGUSR2');
  let name: string | undefined;
  let size = -1;
  await until(
    () => {
      name ??= readdirSync(dir).find((f) => !before.has(f) && f.endsWith('.heapsnapshot'));
      if (!name) return false;
      const now = statSync(join(dir, name)).size;
      const done = now > 0 && now === size;
      size = now;
      return done;
    },
    600_000,
    'the snapshot',
  );
  await new Promise((r) => setTimeout(r, 2000));
  const to = join(process.env.SNAP_DIR ?? dir, `officer-${String(at)}.heapsnapshot`);
  renameSync(join(dir, String(name)), to);
  console.log(`         officer heap snapshot at ${String(at)} voters: ${to}`);
}

async function stopAll(): Promise<void> {
  for (const d of daemons.values()) await d.stop('bench').catch(() => {});
  for (const p of procs.values()) p.child.kill('SIGTERM');
  await new Promise((r) => setTimeout(r, 1000));
  for (const p of procs.values()) if (p.child.exitCode === null) p.child.kill('SIGKILL');
  if (!values.keep) rmSync(root, { recursive: true, force: true });
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Calls a verb until it answers, for a step that waits on records still on their way. */
async function retried(what: string, call: () => Promise<Answer>, ms = 60_000): Promise<Answer> {
  const end = Date.now() + ms;
  for (;;) {
    try {
      return await call();
    } catch (e) {
      if (Date.now() > end)
        throw new Error(`${what}: ${e instanceof Error ? e.message : String(e)}`);
      await sleep(250);
    }
  }
}

/**
 * Voting: once the window opens, each registered voter comes back online, casts and sends, four at
 * a time through each officer, every officer's group at once. A voter's wait is from coming online
 * to its send answering.
 */
async function vote(
  byOfficer: ReadonlyMap<string, readonly string[]>,
  opens: number,
  n: readonly string[],
  e: readonly string[],
): Promise<void> {
  const wait = opens + 2000 - Date.now();
  if (wait > 0) {
    console.log(`vote: waiting ${(wait / 1000).toFixed(0)} s for voting to open`);
    await sleep(wait);
  }
  spent.clear();
  console.log(
    ' voted   elapsed s   voters a second   wait ms: median    p95    max   not sent   resent',
  );
  const share = VOTES > 0 ? Math.ceil(VOTES / byOfficer.size) : Infinity;
  const queues = [...byOfficer.values()].map((all) => {
    const vs = all.slice(0, share);
    const groups: string[][] = [];
    for (let i = 0; i < vs.length; i += POOL_GROUP) groups.push(vs.slice(i, i + POOL_GROUP));
    return groups;
  });
  const total = queues.reduce((k, q) => k + q.reduce((m, g) => m + g.length, 0), 0);
  const began = performance.now();
  let windowStart = began;
  let windowFrom = 0;
  let voted = 0;
  let notSent = 0;
  let resent = 0;
  /** Voters whose officer said their block counts: whole and witnessed. */
  let counted = 0;
  let late = 0;
  let alone = 0;
  let waits: number[] = [];
  const every: number[] = [];
  const cpu0 = cpuNow();
  const loop0 = performance.eventLoopUtilization();
  const report = (): void => {
    if (voted === windowFrom) return;
    if (
      (voted & (voted - 1)) !== 0 &&
      !(EVERY > 0 && voted - windowFrom >= EVERY) &&
      voted !== total
    )
      return;
    const now = performance.now();
    const w = [...waits].sort((a, b) => a - b);
    const q = (p: number): number => w[Math.min(w.length - 1, Math.floor(p * w.length))] ?? 0;
    console.log(
      [
        String(voted).padStart(6),
        ((now - began) / 1000).toFixed(1).padStart(11),
        ((voted - windowFrom) / ((now - windowStart) / 1000)).toFixed(1).padStart(17),
        q(0.5).toFixed(0).padStart(18),
        q(0.95).toFixed(0).padStart(6),
        (w.at(-1) ?? 0).toFixed(0).padStart(6),
        String(notSent).padStart(10),
        String(resent).padStart(8),
      ].join(' '),
    );
    const per = voted - windowFrom;
    console.log(
      '         ' +
        [...spent]
          .sort((x, y) => y[1] - x[1])
          .map(([k, v]) => `${k} ${(v / per).toFixed(0)}`)
          .join(', '),
    );
    spent.clear();
    waits = [];
    windowStart = now;
    windowFrom = voted;
  };
  const tokenOf = (label: string): string => join(root, 'secrets', `${label}.token`);
  // A voter's send: upstream's probe budget, and a one-second quiet before a pool closes.
  const send = ['--pool-quiet-ms', String(values['quiet-ms'])];
  // A voter comes online and casts once; each send is one try. A vote not sent stays saved, and
  // the voter sends it again with the officer's next group, as a returning phone pools with whoever
  // else is sending. A voter's wait runs from coming online to its vote being sent, retries included.
  const began0 = new Map<string, number>();
  const tries = new Map<string, number>();
  const attempt = async (label: string): Promise<boolean> => {
    const vt = ['--token-file', tokenOf(label)];
    if (!began0.has(label)) {
      const t0 = performance.now();
      began0.set(label, t0);
      if (!daemons.has(dirOf(label)) && !procs.has(label)) {
        await boot('voter', label);
        charge('voter boot', t0);
      }
      await cli('voter', label, 'cast', ...n, ...e, ...vt);
    } else resent++;
    tries.set(label, (tries.get(label) ?? 0) + 1);
    let sent = false;
    let last = '';
    try {
      const out = await cli('voter', label, 'send', ...n, ...e, ...vt, ...send);
      // Each ballot of the election answers with its phase.
      const ballots = Array.isArray(out.ballots) ? (out.ballots as { phase?: unknown; counted?: unknown }[]) : [];
      sent = ballots.length > 0 && ballots.every((b) => b.phase === 'sent');
      if (sent && ballots.every((b) => b.counted === true)) counted++;
      last = JSON.stringify(out).slice(0, 200);
    } catch (err) {
      last = String(err).slice(0, 200);
    }
    const done = sent || (tries.get(label) ?? 0) >= 3;
    if (done) {
      if (!sent) {
        if (notSent === 0) console.log(`vote: ${label} not sent: ${last}`);
        notSent++;
      }
      const waited = performance.now() - (began0.get(label) ?? 0);
      waits.push(waited);
      every.push(waited);
      voted++;
    }
    return done;
  };
  await Promise.all(
    queues.map(async (groups, turn) => {
      let carry: string[] = [];
      /** Voters still in a send from an earlier group, each until it ends. */
      const behind = new Set<Promise<void>>();
      for (let k = 0; k < groups.length || carry.length > 0; k++) {
        if (EVERY_MS > 0) {
          const starts = began + (k + turn / queues.length) * EVERY_MS;
          await sleep(Math.max(0, starts - performance.now()));
        }
        const g = [...carry, ...(groups[k] ?? [])];
        carry = [];
        const going = new Set<Promise<void>>();
        let first: () => void = () => {};
        const answered = new Promise<void>((done) => (first = done));
        for (const [x, label] of g.entries()) {
          const one = (async () => {
            if (SPREAD_MS > 0) await sleep((x * SPREAD_MS) / g.length);
            const done = await attempt(label);
            first();
            if (!done) carry.push(label);
            else if (OFFLINE) await stopVoter(label);
            report();
          })();
          going.add(one);
          behind.add(one);
          void one.finally(() => {
            going.delete(one);
            behind.delete(one);
          });
        }
        // A voter slower than the pool's quiet window misses its group's pool, and fewer than three
        // cannot form another. They wait for the next group, as voters do, rather than hold it up
        // until voting closes (2026-12-28: one such voter stopped a 4,096-voter run).
        // Too few to pool with each other: nobody else may come, so they do not hold the run up.
        if (g.length < POOL_MIN) first();
        const all = Promise.all([...going]).then(() => {});
        await Promise.race([
          all,
          answered.then(async () => {
            do await sleep(STRAGGLER_MS);
            while (going.size >= POOL_MIN);
          }),
        ]);
        if (going.size > 0) late += going.size;
      }
      // After the last group nobody else comes: whoever is left has nobody to pool with.
      const end = Date.now() + 90_000;
      while (behind.size > 0 && Date.now() < end) await sleep(250);
      alone += behind.size;
    }),
  );
  console.log(
    `vote: ${String(voted)} voters cast, ${String(voted - notSent)} sent, ${String(counted)} counted, ${String(notSent)} not sent after three tries, ${String(resent)} sends tried again, ${String(late)} missed their group's pool and waited for the next, ${String(alone)} left with nobody to pool with`,
  );
  const took = (performance.now() - began) / 1000;
  every.sort((a, b) => a - b);
  const q = (p: number): string =>
    ((every[Math.min(every.length - 1, Math.floor(p * every.length))] ?? 0) / 1000).toFixed(2);
  console.log(
    `vote: over all ${String(every.length)}: wait median ${q(0.5)} s, 95th percentile ${q(0.95)} s, longest ${q(1)} s; ${took.toFixed(1)} s in all`,
  );
  console.log(
    `vote: processor seconds: ${[...cpuNow()].map(([k, v]) => `${k} ${(v - (cpu0.get(k) ?? 0)).toFixed(1)}`).join(', ')}`,
  );
  // Every voter's daemon shares this thread (`--mode inproc`), disk waits included: near 100% the
  // waits above are the bench's own queue and not the officers'.
  const busy = performance.eventLoopUtilization(loop0).utilization;
  console.log(`vote: the voters' shared thread was busy ${(busy * 100).toFixed(0)}% of the time`);
}

/** Whether every officer ends holding the same shared records, waiting a little for the last ones. */
async function agree(officers: readonly string[]): Promise<void> {
  const shared = sharedRegistry();
  const end = Date.now() + 30_000;
  for (;;) {
    const held = await Promise.all(
      officers.map(async (label) => {
        const s = openCosysStorage(join(dirOf(label), STORE_FILE));
        try {
          return (await s.box.log()).filter((r) => shared.admits(r));
        } finally {
          s.close();
        }
      }),
    );
    const same = new Set(held.map(digestOf)).size === 1;
    if (!same && Date.now() < end) {
      await sleep(1000);
      continue;
    }
    console.log(
      `officers: ${same ? 'each holds the same' : 'NOT the same records:'} ${[...new Set(held.map((h) => h.length))].join(', ')} shared records`,
    );
    return;
  }
}

async function main(): Promise<void> {
  mkdirSync(join(root, 'snaps'), { recursive: true });
  await startRelay();
  const token = file('officer.token', bytesToHex(new Uint8Array(32).fill(7)));
  const t = ['--token-file', token];
  await boot('officer', 'officer');
  const net = String(
    (await cli('officer', 'officer', 'found', '--name', 'River Town', ...t)).networkHash,
  );
  const authority = String(
    (await cli('officer', 'officer', 'authority-id', '--network-hash', net)).authorityId8,
  );
  const n = ['--network', net];
  const at = [...n, '--authority', authority];
  // Registration ends a step before voting opens, so with --vote the lead covers every join.
  const leadMs = VOTE ? Number(values['vote-lead-ms'] || String(MAX * 400 + 600_000)) : 86_400_000;
  const created = Date.now();
  const timeline = VOTE
    ? ['--lead-ms', String(leadMs), '--window-ms', String(values['vote-window-ms'])]
    : ['--lead-ms', String(leadMs)];
  const election = String(
    (await cli('officer', 'officer', 'create-election', ...n, ...t, ...timeline)).electionId,
  );
  const e = ['--election', election];
  if (VOTE) {
    // A ballot, signed off, and two keyholders who run the key ceremony, as the pooled script does.
    const ballot = String(
      (await cli('officer', 'officer', 'ballot-submit', ...n, ...e, ...t)).ballotId,
    );
    await cli('officer', 'officer', 'task-sign', ...n, ...e, '--ballot', ballot, ...t);
    const shares: string[] = [];
    for (const kh of ['kh-a', 'kh-b'])
      shares.push(
        String(
          (await cli('officer', 'officer', 'invite-keyholder', ...n, ...e, ...t, '--name', kh))
            .shareFile,
        ),
      );
    const khCode = join(root, 'secrets', 'kh-code');
    const khFp = join(root, 'secrets', 'kh-fp');
    await cli(
      'officer',
      'officer',
      'mint',
      '--network-hash',
      net,
      '--code-file',
      khCode,
      '--fingerprint-file',
      khFp,
    );
    const kht = ['--token-file', file('kh.token', bytesToHex(new Uint8Array(32).fill(5)))];
    for (const [k, kh] of ['kh-a', 'kh-b'].entries()) {
      await boot('keyholder', kh);
      await cli(
        'keyholder',
        kh,
        'join',
        '--code-file',
        khCode,
        '--expect-fingerprint-file',
        khFp,
        '--network-hash',
        net,
        '--expect-name',
        'River Town',
        ...kht,
      );
      await retried(`${kh} accept`, () =>
        cli('keyholder', kh, 'accept', ...n, '--share-file', String(shares[k]), ...kht),
      );
    }
    const kh = [...n, ...e, ...kht, '--bound-ms', '1000'];
    // Each turn of the key ceremony waits a second for the other keyholder's part; a turn that
    // times out is one more turn. The key is made when the status says complete.
    for (let turn = 0; ; turn++) {
      for (const k of ['kh-a', 'kh-b'])
        await cli('keyholder', k, 'dkg', ...kh).catch((err: unknown) => {
          if (!String(err).includes('dkg-timeout')) throw err;
          return {};
        });
      const status = await cli('keyholder', 'kh-a', 'dkg-status', ...n, ...e);
      if (status.phase === 'complete') break;
      if (status.phase === 'failed' || status.phase === 'blocked' || turn > 30)
        throw new Error(`the key ceremony did not complete: ${String(status.phase)}`);
    }
    console.log(
      `vote: keyholders seated and the key made; voting opens ${((created + leadMs - Date.now()) / 1000).toFixed(0)} s from now`,
    );
  }
  await cli('officer', 'officer', 'enable-intake', ...at, ...t);
  // A voter code admits `VOTER_INVITE_USES` joins: each officer mints another for each thousand.
  const mint = async (
    officer: string,
    k: number | string,
  ): Promise<{ code: string; fp: string }> => {
    const code = join(root, 'secrets', `code-${officer}-${String(k)}`);
    const fp = join(root, 'secrets', `fp-${officer}-${String(k)}`);
    await cli(
      'officer',
      officer,
      'mint',
      '--network-hash',
      net,
      '--code-file',
      code,
      '--fingerprint-file',
      fp,
    );
    return { code, fp };
  };
  const officers = ['officer'];
  // The other officers join with a code of their own, so the founder's first voter code admits a
  // thousand voters (2026-12-18: three officers' joins took three of its uses, and the founder's
  // 997th voter was refused).
  const first = await mint('officer', 'officers');
  const codes = new Map<string, Promise<{ code: string; fp: string }>>();
  codes.set('officer', mint('officer', 0));
  await codes.get('officer');
  // Each further officer joins with the founder's code, accepts an officer invitation, is added to
  // the administration with the `vrg` scope, publishes its intake key and mints its own code.
  for (let k = 1; k < OFFICERS; k++) {
    const label = `officer-${String(k)}`;
    const share = join(root, 'secrets', `${label}.share`);
    await cli(
      'officer',
      'officer',
      'invite-officer',
      ...n,
      '--name',
      `Officer ${String(k)}`,
      '--title',
      'Clerk',
      '--scopes',
      'vrg',
      '--share-file',
      share,
      ...t,
    );
    await boot('officer', label);
    await cli(
      'officer',
      label,
      'join',
      '--code-file',
      first.code,
      '--expect-fingerprint-file',
      first.fp,
      '--network-hash',
      net,
      '--expect-name',
      'River Town',
      '--user-name',
      `Officer ${String(k)}`,
      ...t,
    );
    await retried(`${label} accept`, () =>
      cli('officer', label, 'accept-invite', ...n, '--kind', 'officer', '--share-file', share),
    );
    const pub = new Vault(dirOf(label)).publicKey();
    if (pub === null) throw new Error(`${label} has no key`);
    await retried(`${label} added`, () =>
      cli(
        'officer',
        'officer',
        'propose-admin',
        ...n,
        '--add',
        userIdOf(pub).slice(0, 8),
        '--title',
        'Clerk',
        '--scopes',
        'vrg',
        '--delay-ms',
        '0',
        ...t,
      ),
    );
    await retried(`${label} intake`, () => cli('officer', label, 'enable-intake', ...at, ...t));
    if (values['officers-away']) {
      await stopVoter(label);
      continue;
    }
    officers.push(label);
    codes.set(label, mint(label, 0));
    await codes.get(label);
  }
  const registrant = (i: number): string =>
    file(
      `registrant-${String(i)}.json`,
      JSON.stringify({
        firstName: 'Asha',
        lastName: `Rai${String(i)}`,
        dob: '1990-01-01',
        email: `asha${String(i)}@example.org`,
        phone: `98${String(i).padStart(8, '0')}`,
        addressLine1: 'Ward 4',
        addressLine2: '',
        addressLine3: '',
        party: '',
      }),
    );
  console.log(
    `mode ${MODE}${OFFICER_PROCS ? ', officers in their own processes' : ''}${OFFICERS > 1 ? `, ${String(OFFICERS)} officers` : ''}${PARALLEL > 1 ? `, ${String(PARALLEL)} joins at once` : ''}${OFFLINE ? ', voters offline once registered' : ''}: relay and officers up, rss ${totalRss().toFixed(0)} MB; budget ${String(BUDGET)} MB`,
  );
  console.log(
    ' voters   elapsed s   ms a voter (last window)   officer rss MB   total rss MB   MB a voter',
  );
  const joinCpu = cpuNow();
  // One voter joins through its officer and is registered by it, end to end.
  const admitted = new Map<string, number>();
  /** Each officer's registered voters, for the vote. */
  const byOfficer = new Map<string, string[]>();
  const one = async (i: number): Promise<void> => {
    const label = `v${String(i)}`;
    const officer = officers[i % officers.length] ?? 'officer';
    // A code admits a thousand; the officer mints the next before the thousandth's turn, and a
    // voter after it waits for that mint rather than taking the spent code.
    const nth = admitted.get(officer) ?? 0;
    admitted.set(officer, nth + 1);
    if (nth > 0 && nth % 1000 === 0) codes.set(officer, mint(officer, nth / 1000));
    const pending = codes.get(officer);
    if (!pending) throw new Error(`no code for ${officer}`);
    const { code } = await pending;
    const b0 = performance.now();
    await boot('voter', label);
    charge('voter boot', b0);
    const vt = [
      '--token-file',
      file(`${label}.token`, bytesToHex(new Uint8Array(32).fill((i % 200) + 20))),
    ];
    const o = [...at];
    await cli('voter', label, 'join', '--code-file', code, ...vt);
    const reg = await cli(
      'voter',
      label,
      'register',
      ...n,
      '--registrant-file',
      registrant(i),
      '--election',
      election,
      ...vt,
    );
    await cli('voter', label, 'stage-association', ...n, ...vt);
    await cli('officer', officer, 'peer-sync', ...o, ...t);
    await cli('officer', officer, 'registrations', ...o, '--status', 'p');
    await retried(`${label} approve`, async () => {
      await cli('officer', officer, 'peer-sync', ...o, ...t);
      return cli(
        'officer',
        officer,
        'approve',
        ...o,
        '--request',
        String(reg.registrantId),
        '--checklist',
        'id',
        ...t,
      );
    });
    await cli('officer', officer, 'peer-sync', ...o, ...t);
    // The decision waits are a minute: the laptop is shared, and a ten-second wait ended whole runs
    // when another job took every core for a while (2026-12-18). A slow window shows it instead.
    await cli('voter', label, 'answer-challenge', ...n, ...vt, '--wait-ms', '60000');
    await cli('officer', officer, 'peer-sync', ...o, ...t);
    await cli(
      'voter',
      label,
      'read-decision',
      ...n,
      '--wait-for',
      'registered',
      '--wait-ms',
      '60000',
    );
    const mine = byOfficer.get(officer) ?? [];
    mine.push(label);
    byOfficer.set(officer, mine);
  };
  const began = performance.now();
  let windowStart = began;
  let windowFrom = 0;
  let joined = 0;
  let next = 0;
  let stop: string | null = null;
  let closed = false;
  const report = async (): Promise<void> => {
    const total = totalRss();
    if (joined === windowFrom) return;
    if (
      (joined & (joined - 1)) === 0 ||
      (EVERY > 0 && joined % EVERY === 0) ||
      joined === MAX ||
      total > BUDGET
    ) {
      const now = performance.now();
      console.log(
        [
          String(joined).padStart(7),
          ((now - began) / 1000).toFixed(1).padStart(11),
          ((now - windowStart) / (joined - windowFrom)).toFixed(0).padStart(26),
          officerRss().toFixed(0).padStart(16),
          total.toFixed(0).padStart(14),
          (total / joined).toFixed(1).padStart(12),
        ].join(' '),
      );
      const per = joined - windowFrom;
      console.log(
        '         ' +
          [...spent]
            .sort((x, y) => y[1] - x[1])
            .map(([k, v]) => `${k} ${(v / per).toFixed(0)}`)
            .join(', '),
      );
      spent.clear();
      windowStart = now;
      windowFrom = joined;
    }
    if (total > BUDGET) stop ??= `memory passed the ${String(BUDGET)} MB budget`;
  };
  const worker = async (): Promise<void> => {
    while (stop === null && next < MAX) {
      const i = next++;
      const profiling = PARALLEL === 1 && PROFILE_AT.has(i + 1) ? await startProfile() : null;
      try {
        await one(i);
      } catch (e) {
        // With --vote, registration closing ends registration: the voters registered so far vote.
        if (VOTE && String(e).includes('registration-closed')) {
          closed = true;
          stop ??= `registration closed after ${String(joined)} voters`;
          return;
        }
        stop ??= `step failed after ${String(joined)} voters: ${e instanceof Error ? e.message.slice(0, 300) : String(e)}`;
        return;
      }
      joined++;
      if (profiling) await profiling(joined);
      if (OFFLINE) await stopVoter(`v${String(i)}`);
      if (SNAP_AT.has(joined)) await snapshot(joined);
      await report();
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, () => worker()));
  console.log(
    `stopped: ${stop ?? `reached --max ${String(MAX)}`}; ${String(joined)} voters joined and registered`,
  );
  const used = cpuNow();
  console.log(
    `joining: processor ms a voter: ${[...used].map(([k, v]) => `${k} ${((1000 * (v - (joinCpu.get(k) ?? 0))) / Math.max(1, joined)).toFixed(1)}`).join(', ')}`,
  );
  if (VOTE && (stop === null || closed)) await vote(byOfficer, created + leadMs, n, e);
  const settle = Number(values['settle-ms']);
  if (settle > 0) await new Promise((r) => setTimeout(r, settle));
  if (officers.length > 1) await agree(officers);
  await stopAll();
}

void main().catch(async (e: unknown) => {
  console.error(e);
  await stopAll();
  process.exit(1);
});
