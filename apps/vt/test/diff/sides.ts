/**
 * The two sides of the differential runner, each over its own loopback setup (ADR-0009): a relay,
 * one daemon process per peer, and the `vt` command line. Upstream (U) runs from a built clone
 * outside this repository (`VT_UPSTREAM`); vt (C) runs from this workspace, its daemons as
 * processes and its calls through `runCli` in this process, which is the same code as its bin.
 *
 * Waiting for a stopped daemon to exit, and for a started one to write its port file, are
 * internal steps: silent in the relation.
 *
 * @module
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { runCli } from '../../src/cli/cli';
import { SHIM, serveBridge } from './bridge';
import {
  AUTHORITY,
  BALLOT,
  SECRET_PREFIX,
  PRIVATE_FILE_PREFIX,
  writePrivateFile,
  REQUEST,
  PENDING_REQUEST,
  NO_REQUEST,
  REGISTRANT,
  NO_REGISTRANT,
  DEVICE,
  NO_DEVICE,
  NONCE,
  NO_NONCE,
  REASSOCIATION,
  NO_REASSOCIATION,
  SHARE_PREFIX,
  ELECTION,
  ME8,
  NET,
  OFFICER_NET,
  OFFICER_ELECTION,
  NO_AUTHORITY,
  NO_BALLOT,
  NEW_SHARE,
  ADDED_KEY,
  NO_KEY,
  NO_SLOT,
  SLOT,
  BROWSER,
  NO_BROWSER,
  NO_ELECTION,
  NO_ME8,
  NO_NET,
  PEERS,
  groupAt,
  SHARE,
  REVISION,
  REVISION_FILE,
  RELAYS,
  RELAYS_FILE,
  TOKEN,
  type Label,
  type Step,
} from './script';

export interface Raw {
  readonly exit: number;
  readonly out: string;
  readonly err: string;
}

interface Command {
  readonly cmd: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env?: NodeJS.ProcessEnv;
}

export interface Side {
  readonly name: 'upstream' | 'cosys';
  readonly relay: (scratch: string) => Command;
  readonly vt: Command;
  /** Runs one `vt` call; defaults to spawning `vt`. */
  readonly call?: (argv: readonly string[]) => Promise<Raw>;
  /** How long a daemon may take to boot. */
  readonly bootMs: number;
}

const VT_DIR = fileURLToPath(new URL('../../', import.meta.url));
const cleanEnv = (): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = { ...process.env, FORCE_COLOR: '0' };
  delete env['NODE_OPTIONS'];
  delete env['DEBUG'];
  delete env['VT_PEER'];
  return env;
};

export const cosys: Side = {
  name: 'cosys',
  relay: (s) => ({
    cmd: process.execPath,
    args: ['--import', 'tsx', 'src/relay/main.ts', '--key-file', join(s, 'relay.key')],
    cwd: VT_DIR,
  }),
  vt: { cmd: process.execPath, args: ['--import', 'tsx', 'src/bin/vt.ts'], cwd: VT_DIR },
  call: async (argv) => {
    let out = '';
    let err = '';
    const exit = await runCli(argv, { out: (t) => void (out += t), err: (t) => void (err += t) });
    return { exit, out, err };
  },
  bootMs: 30_000,
};

export function upstream(root: string): Side {
  const port = 20000 + Math.floor(Math.random() * 20000);
  return {
    name: 'upstream',
    relay: (s) => ({
      cmd: process.execPath,
      args: [
        'relay-only.mjs',
        '--key-file',
        join(s, 'relay-key.pb'),
        '--port',
        String(port),
        '--lan-ip',
        '127.0.0.1',
        '--bootstrap-out',
        join(s, 'bootstrap.json'),
      ],
      cwd: join(root, 'packages', 'p2p-probe-host'),
    }),
    vt: {
      cmd: process.execPath,
      args: [join(root, 'packages', 'vote-cli', 'dist', 'bin', 'vt.js')],
      cwd: join(root, 'packages', 'vote-cli'),
    },
    bootMs: 300_000,
  };
}

interface Proc {
  readonly child: ChildProcess;
  out: string;
  exited: Promise<number>;
}

function launch(c: Command, extra: readonly string[] = []): Proc {
  const child = spawn(c.cmd, [...c.args, ...extra], {
    cwd: c.cwd,
    env: c.env ?? cleanEnv(),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const p: Proc = {
    child,
    out: '',
    exited: new Promise((r) => child.once('exit', (code) => r(code ?? 1))),
  };
  child.stdout?.setEncoding('utf8').on('data', (d: string) => (p.out += d));
  child.stderr?.resume();
  return p;
}

async function until(test: () => boolean, ms: number, what: string): Promise<void> {
  const end = Date.now() + ms;
  while (!test()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

/**
 * Each label's approval token file (0600, 32 random bytes as hex), the network hash its latest
 * `found` answered, the officer id prefix its latest `admin` answered and the election id its latest
 * `create-election` answered, so a script can name them before either side has made them.
 */
/** What a run makes along the way: tokens, the networks and elections its peers name, shares. */
export class Made {
  private readonly nets = new Map<Label, string>();
  private readonly me8s = new Map<Label, string>();
  /** Each peer's share paths, in the order its calls named them. */
  private readonly shares = new Map<Label, string[]>();
  private readonly elections = new Map<Label, string>();
  private readonly authorities = new Map<Label, string>();
  private readonly ballots = new Map<Label, string>();
  private readonly requests = new Map<Label, string>();
  private readonly pendingRequests = new Map<Label, string>();
  private readonly registrants = new Map<Label, string>();
  private readonly devices = new Map<Label, string>();
  private readonly nonces = new Map<Label, string>();
  private readonly reassociations = new Map<Label, string>();
  private made = 0;
  private readonly slots = new Map<Label, string>();
  private readonly addedKeys = new Map<Label, string>();
  private readonly browsers = new Map<Label, string>();
  constructor(private readonly scratch: string) {
    mkdirSync(join(scratch, 'tokens'), { recursive: true, mode: 0o700 });
    mkdirSync(join(scratch, 'secrets'), { recursive: true, mode: 0o700 });
  }
  /** A path in the side's `secrets` directory (0700, outside any repository) that no file has yet. */
  private newShare(label: Label): string {
    const path = join(this.scratch, 'secrets', `${label}-${++this.made}.share`);
    this.shares.set(label, [...(this.shares.get(label) ?? []), path]);
    return path;
  }
  revisionFile(): string {
    const path = join(this.scratch, 'tokens', 'revision.json');
    if (!existsSync(path)) writeFileSync(path, REVISION_FILE, { mode: 0o600, flag: 'wx' });
    return path;
  }
  relaysFile(): string {
    const path = join(this.scratch, 'tokens', 'relays.txt');
    if (!existsSync(path)) writeFileSync(path, RELAYS_FILE, { mode: 0o600, flag: 'wx' });
    return path;
  }
  token(label: Label): string {
    const path = join(this.scratch, 'tokens', `${label}.token`);
    if (!existsSync(path))
      writeFileSync(path, `${randomBytes(32).toString('hex')}\n`, { mode: 0o600, flag: 'wx' });
    return path;
  }
  /** A file in this side's private `secrets` directory, which is made 0700 on first use. */
  secret(name: string): string {
    const dir = join(this.scratch, 'secrets');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return join(dir, name);
  }
  /** A file of `PRIVATE_FILES`, written 0600 into the `secrets` directory. */
  privateFile(name: string): string {
    return writePrivateFile(this.secret(name), name);
  }
  resolve(label: Label, flags: readonly string[]): string[] {
    return flags.map((f) =>
      f === TOKEN
        ? this.token(label)
        : f === NET
          ? (this.nets.get(label) ?? NO_NET)
          : f === OFFICER_NET
            ? (this.nets.get('officer') ?? NO_NET)
            : f === OFFICER_ELECTION
              ? (this.elections.get('officer') ?? NO_ELECTION)
              : f === ME8
                ? (this.me8s.get(label) ?? NO_ME8)
                : f === ELECTION
                  ? (this.elections.get(label) ?? NO_ELECTION)
                  : f === AUTHORITY
                    ? (this.authorities.get(label) ?? NO_AUTHORITY)
                    : f === BALLOT
                      ? (this.ballots.get(label) ?? NO_BALLOT)
                      : f === RELAYS
                        ? this.relaysFile()
                        : f === REVISION
                          ? this.revisionFile()
                          : f === REQUEST
                            ? (this.requests.get(label) ?? NO_REQUEST)
                            : f === PENDING_REQUEST
                              ? (this.pendingRequests.get(label) ?? NO_REQUEST)
                              : f === REGISTRANT
                                ? (this.registrants.get(label) ?? NO_REGISTRANT)
                                : f === DEVICE
                                  ? (this.devices.get(label) ?? NO_DEVICE)
                                  : f === NONCE
                                    ? (this.nonces.get(label) ?? NO_NONCE)
                                    : f === REASSOCIATION
                                      ? (this.reassociations.get(label) ?? NO_REASSOCIATION)
                                      : f === ADDED_KEY
                                        ? (this.addedKeys.get(label) ?? NO_KEY)
                                        : f === BROWSER
                                          ? (this.browsers.get(label) ?? NO_BROWSER)
                                          : f === SLOT
                                            ? (this.slots.get(label) ?? NO_SLOT)
                                            : f === NEW_SHARE
                                              ? this.newShare(label)
                                              : f === SHARE
                                                ? ([...(this.shares.get(label) ?? [])]
                                                    .reverse()
                                                    .find((p) => existsSync(p)) ??
                                                  join(this.scratch, 'secrets', 'none.share'))
                                                : f.startsWith(SECRET_PREFIX)
                                                  ? this.secret(f.slice(SECRET_PREFIX.length))
                                                  : f.startsWith(PRIVATE_FILE_PREFIX)
                                                    ? this.privateFile(
                                                        f.slice(PRIVATE_FILE_PREFIX.length),
                                                      )
                                                    : f,
    );
  }
  saw(step: Extract<Step, { kind: 'call' }>, raw: Raw): void {
    if (raw.exit !== 0) return;
    let answer: {
      networkHash?: unknown;
      me8?: unknown;
      electionId?: unknown;
      authorityId8?: unknown;
      id?: unknown;
      ballotId?: unknown;
      rows?: unknown;
      associations?: unknown;
      challenges?: unknown;
      pending?: unknown;
      requestId?: unknown;
      officer?: unknown;
      added?: unknown;
      browsers?: unknown;
    };
    try {
      answer = JSON.parse(raw.out.split('\n')[0] ?? '') as typeof answer;
    } catch {
      return; // not an answer
    }
    if ((step.verb === 'found' || step.verb === 'join') && typeof answer.networkHash === 'string')
      this.nets.set(step.label, answer.networkHash);
    if (step.verb === 'admin' && typeof answer.me8 === 'string')
      this.me8s.set(step.label, answer.me8);
    if (step.verb === 'admin' && typeof answer.authorityId8 === 'string')
      this.authorities.set(step.label, answer.authorityId8);
    if (step.verb === 'add-key' && typeof answer.added === 'string')
      this.addedKeys.set(step.label, answer.added);
    if (step.verb === 'invites' && Array.isArray(answer.officer)) {
      const rows = (answer.officer as { slot: string; name: string }[])
        .slice()
        .sort((a, b) => a.name.localeCompare(b.name) || (a.slot < b.slot ? -1 : 1));
      if (rows[0]) this.slots.set(step.label, rows[0].slot);
    }
    if (step.verb === 'create-election' && typeof answer.electionId === 'string')
      this.elections.set(step.label, answer.electionId);
    if (step.verb === 'authority-id' && typeof answer.authorityId8 === 'string')
      this.authorities.set(step.label, answer.authorityId8);
    const first = Array.isArray(answer.rows) ? (answer.rows[0] as { requestId?: unknown }) : null;
    if (step.verb === 'registrations' && typeof first?.requestId === 'string')
      this.requests.set(step.label, first.requestId);
    const pending = Array.isArray(answer.rows)
      ? (answer.rows as { requestId?: unknown; status?: unknown }[]).find((r) => r.status === 'p')
      : undefined;
    if (step.verb === 'registrations' && typeof pending?.requestId === 'string')
      this.pendingRequests.set(step.label, pending.requestId);
    const firstOf = (list: unknown, key: string): unknown =>
      Array.isArray(list) ? (list[0] as Record<string, unknown> | undefined)?.[key] : undefined;
    const browser = firstOf(answer.browsers, 'nonce');
    if (step.verb === 'paired-browsers' && typeof browser === 'string')
      this.browsers.set(step.label, browser);
    const registrant = firstOf(answer.rows, 'registrantId');
    if (step.verb === 'registrants' && typeof registrant === 'string')
      this.registrants.set(step.label, registrant);
    const device = firstOf(answer.associations, 'deviceKey8');
    if (step.verb === 'associations' && typeof device === 'string')
      this.devices.set(step.label, device);
    const nonce = firstOf(answer.challenges, 'nonce');
    if (step.verb === 'attestation-challenges' && typeof nonce === 'string')
      this.nonces.set(step.label, nonce);
    const reassociation =
      step.verb === 'reassociate' ? answer.requestId : firstOf(answer.pending, 'requestId');
    if (
      (step.verb === 'reassociations' || step.verb === 'reassociate') &&
      typeof reassociation === 'string'
    )
      this.reassociations.set(step.label, reassociation);
    // A voter learns an election's id from its card.
    if (step.role === 'voter' && step.verb === 'election' && typeof answer.id === 'string')
      this.elections.set(step.label, answer.id);
    if (step.verb === 'ballot-submit' && typeof answer.ballotId === 'string')
      this.ballots.set(step.label, answer.ballotId);
  }
}

/** Runs a script on one side and returns each step's raw outcome. */
export async function runScript(
  side: Side,
  script: readonly Step[],
  party: string,
): Promise<Raw[]> {
  const scratch = mkdtempSync(join(tmpdir(), `vt-diff-${side.name}-`));
  const relay = launch(side.relay(scratch));
  const daemons = new Map<Label, Proc>();
  const made = new Made(scratch);
  const dir = (label: Label): string => join(scratch, 'run', party, label);
  try {
    await until(() => relay.out.includes('RELAY_READY'), 90_000, 'the relay');
    const line = relay.out.split('\n').find((l) => l.startsWith('RELAY_MULTIADDR='));
    writeFileSync(join(scratch, 'relay.env'), `${line}\n`, { mode: 0o600 });
    mkdirSync(join(scratch, 'run', party), { recursive: true, mode: 0o700 });
    const results: Raw[] = [];
    const call = async (step: Extract<Step, { kind: 'call' }>): Promise<Raw> => {
      const flags = made.resolve(
        step.label,
        step.flags.map((f) =>
          f.startsWith(SHARE_PREFIX)
            ? join(dir('officer'), 'secrets', `${f.slice(SHARE_PREFIX.length)}.share`)
            : f,
        ),
      );
      const argv = [step.role, step.verb, '--peer', dir(step.label), ...flags];
      return side.call ? await side.call(argv) : await spawnCall(side.vt, argv);
    };
    const began: number[] = [];
    for (let at = 0; at < script.length; at++) {
      const step = script[at] as Step;
      began[at] = Date.now();
      // Calls of one group run at once (voters pooling together); each keeps its own outcome.
      if (step.kind === 'call' && step.group !== undefined) {
        const group = groupAt(script, at);
        at += group.length - 1;
        const raws = await Promise.all(group.map((s) => call(s)));
        group.forEach((s, i) => made.saw(s, raws[i] as Raw));
        if (process.env.VT_DIFF_TRACE)
          group.forEach((s, i) =>
            appendFileSync(
              process.env.VT_DIFF_TRACE as string,
              `${side.name} ${results.length + i} ${s.verb}@${s.label} exit=${raws[i]?.exit} ${raws[i]?.out.trim().slice(0, 400)} ${raws[i]?.err.trim().slice(0, 400)}\n`,
            ),
          );
        results.push(...raws);
        continue;
      }
      if (step.kind === 'pause') {
        const from = step.since === undefined ? Date.now() : (began[step.since] ?? Date.now());
        await new Promise((r) => setTimeout(r, Math.max(0, from + step.ms - Date.now())));
        results.push({ exit: 0, out: '', err: '' });
        continue;
      }
      if (step.kind === 'start') {
        const argv = [
          PEERS[step.label],
          'start',
          '--state',
          dir(step.label),
          '--relay',
          join(scratch, 'relay.env'),
          '--party',
          party,
          ...(step.flags ?? []),
        ];
        // Each daemon reaches the fake bridge through the shim (`bridge.ts`).
        const bridge = await serveBridge();
        const p = launch(
          {
            ...side.vt,
            args: ['--import', SHIM, ...side.vt.args],
            env: { ...cleanEnv(), VT_DIFF_BRIDGE: bridge },
          },
          argv,
        );
        daemons.set(step.label, p);
        let code: number | null = null;
        void p.exited.then((c) => (code = c));
        // Both sides write the port file and then print the ready line, so wait for both: the
        // line is part of what is compared, and under load it can trail the file.
        await until(
          () =>
            code !== null ||
            (existsSync(join(dir(step.label), 'ctl.port')) && /^VT-DAEMON-READY /m.test(p.out)),
          side.bootMs,
          `${step.label} to boot`,
        );
        const shown = p.out
          .split('\n')
          .filter((l) => /^VT-DAEMON-(POSTURE|READY|BOOT-FAILED)/.test(l));
        results.push({ exit: code ?? 0, out: shown.join('\n'), err: '' });
        continue;
      }
      const raw = await call(step);
      made.saw(step, raw);
      results.push(raw);
      // `VT_DIFF_TRACE=<file>` appends each call as it ends, to watch a long script run.
      if (process.env.VT_DIFF_TRACE)
        appendFileSync(
          process.env.VT_DIFF_TRACE,
          `${side.name} ${results.length - 1} ${step.verb}@${step.label} exit=${raw.exit} ${raw.out.trim().slice(0, 400)} ${raw.err.trim().slice(0, 400)}\n`,
        );
      if (step.verb === 'stop' && raw.exit === 0) {
        const p = daemons.get(step.label);
        if (p) await Promise.race([p.exited, new Promise((r) => setTimeout(r, 30_000))]);
        daemons.delete(step.label);
      }
    }
    return results;
  } finally {
    for (const p of daemons.values()) p.child.kill('SIGTERM');
    await Promise.all([...daemons.values()].map((p) => p.exited));
    relay.child.kill('SIGTERM');
    await relay.exited;
    rmSync(scratch, { recursive: true, force: true });
  }
}

async function spawnCall(c: Command, argv: readonly string[]): Promise<Raw> {
  const child = spawn(c.cmd, [...c.args, ...argv], {
    cwd: c.cwd,
    env: cleanEnv(),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  let err = '';
  child.stdout.setEncoding('utf8').on('data', (d: string) => (out += d));
  child.stderr.setEncoding('utf8').on('data', (d: string) => (err += d));
  const exit = await new Promise<number>((r) => child.once('exit', (code) => r(code ?? 1)));
  return { exit, out, err };
}

/** Reads the recorded upstream transcript, or `null` when none is recorded yet. */
export function readTranscript<T>(path: string): T | null {
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as T) : null;
}
