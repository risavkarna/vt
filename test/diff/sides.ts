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
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { runCli } from '../../src/cli/cli';
import {
  AUTH8,
  ELECTION,
  ME8,
  NET,
  NEW_SHARE,
  NO_ELECTION,
  NO_ME8,
  NO_NET,
  PEERS,
  SHARE,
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
class Made {
  private readonly nets = new Map<Label, string>();
  private readonly me8s = new Map<Label, string>();
  private readonly auth8s = new Map<Label, string>();
  /** Each peer's share paths, in the order its calls named them. */
  private readonly shares = new Map<Label, string[]>();
  private readonly elections = new Map<Label, string>();
  private made = 0;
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
  token(label: Label): string {
    const path = join(this.scratch, 'tokens', `${label}.token`);
    if (!existsSync(path))
      writeFileSync(path, `${randomBytes(32).toString('hex')}\n`, { mode: 0o600, flag: 'wx' });
    return path;
  }
  resolve(label: Label, flags: readonly string[]): string[] {
    return flags.map((f) => {
      switch (f) {
        case TOKEN:
          return this.token(label);
        case NET:
          return this.nets.get(label) ?? NO_NET;
        case ME8:
          return this.me8s.get(label) ?? NO_ME8;
        case ELECTION:
          return this.elections.get(label) ?? NO_ELECTION;
        case AUTH8:
          return this.auth8s.get(label) ?? NO_ME8;
        case NEW_SHARE:
          return this.newShare(label);
        case SHARE:
          return (
            [...(this.shares.get(label) ?? [])].reverse().find((p) => existsSync(p)) ??
            join(this.scratch, 'secrets', 'none.share')
          );
        default:
          return f;
      }
    });
  }
  saw(step: Extract<Step, { kind: 'call' }>, raw: Raw): void {
    if (raw.exit !== 0) return;
    let answer: {
      networkHash?: unknown;
      me8?: unknown;
      authorityId8?: unknown;
      electionId?: unknown;
    };
    try {
      answer = JSON.parse(raw.out.split('\n')[0] ?? '') as typeof answer;
    } catch {
      return; // not an answer
    }
    if (step.verb === 'found' && typeof answer.networkHash === 'string')
      this.nets.set(step.label, answer.networkHash);
    if (step.verb === 'admin' && typeof answer.me8 === 'string')
      this.me8s.set(step.label, answer.me8);
    if (step.verb === 'admin' && typeof answer.authorityId8 === 'string')
      this.auth8s.set(step.label, answer.authorityId8);
    if (step.verb === 'create-election' && typeof answer.electionId === 'string')
      this.elections.set(step.label, answer.electionId);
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
    for (const step of script) {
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
        ];
        const p = launch(side.vt, argv);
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
      const flags = made.resolve(step.label, step.flags);
      const argv = [step.role, step.verb, '--peer', dir(step.label), ...flags];
      const raw = side.call ? await side.call(argv) : await spawnCall(side.vt, argv);
      made.saw(step, raw);
      results.push(raw);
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
