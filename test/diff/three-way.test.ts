/**
 * The three-way differential (plan 7.5, ADR-0010 §4): the same seeded script over vt on the CoSys
 * stack, vt on the bridge stack and upstream `vt`, normalised answers agreeing three ways.
 *
 * The two vt runs are in-process daemons (`runDaemon` through the same `runCli` the process
 * differential's calls use), so no upstream build is needed and the run is quick: CoSys is SQLite
 * storage behind the loopback relay courier, as in the process differential; bridge is Quereus
 * storage behind the libp2p courier with
 * shared mailboxes (`--stack bridge`, `src/bridge/stacks.ts`). Upstream is the recording at the
 * pinned commit, compared as `test/diff/read-verbs.test.ts` compares it. The process-level bridge
 * (daemons as processes, mailboxes across them) is plan 7.4's open remainder, not this test. The
 * readback link fields are the one stack observable: they compare as up or down on all three runs
 * (deviation X8, bridge note), because a relay link and a direct libp2p link are different kinds
 * of up.
 *
 * Selection is by rule, stated here so nobody tunes it to a pass: a script runs only when no label
 * is started twice (a restarted bridge daemon reads an empty store in this slice, plan 7.3) and it
 * has no pause step (timing is the process differential's subject, and a pause would hold this
 * test for its length). Every excluded script is excluded by those rules, whichever way it would
 * have gone.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { jsonEquals } from '@cosys/meta';
import { describe, expect, test } from 'vitest';

import { Mailboxes } from '../../src/boxes/courier';
import type { Stack } from '../../src/boxes/stacks';
import { runCli } from '../../src/cli/cli';
import { runDaemon, type Daemon } from '../../src/daemon/main';
import { builtVerbs, scriptVerbs } from '../support/catalogue';
import { describeRecorded, sayWhySkipped } from '../support/recording';
import { Ids, lines, normaliseLine, type Outcome } from './normalise';
import { routeBridgeHere } from './bridge';
import { FIXED, PEERS, SHARE_PREFIX, groupAt, makeScript, scriptHash, type Label, type Step } from './script';
import { Made, readTranscript, type Raw } from './sides';
import { TRANSCRIPT_PATH, type Transcript } from './transcript';

const RELAYS = ['/ip4/127.0.0.1/tcp/1/p2p/relaytest'];
const VT_DIR = fileURLToPath(new URL('../../', import.meta.url));

/** Starts the loopback relay the CoSys side dials, as the process differential's relay does. */
async function startRelay(scratch: string): Promise<ChildProcess> {
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', 'src/relay/main.ts', '--key-file', join(scratch, 'relay.key')],
    { cwd: VT_DIR, env: { ...process.env, FORCE_COLOR: '0' }, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let out = '';
  child.stdout?.on('data', (d: Buffer) => void (out += d.toString()));
  const deadline = Date.now() + 90_000;
  for (;;) {
    const line = out.split('\n').find((l) => l.startsWith('RELAY_MULTIADDR='));
    if (line && out.includes('RELAY_READY')) {
      writeFileSync(join(scratch, 'relay.env'), `${line}\n`, { mode: 0o600 });
      return child;
    }
    if (child.exitCode !== null) throw new Error(`the loopback relay exited (${child.exitCode})`);
    if (Date.now() > deadline) throw new Error('the loopback relay did not come up');
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** No label started twice: a restart is the one step the bridge slice cannot yet honour. */
const noRestart = (script: readonly Step[]): boolean => {
  const starts = script.filter((s) => s.kind === 'start').map((s) => s.label);
  return new Set(starts).size === starts.length;
};
/** No pause step: timing belongs to the process differential, and a long pause holds this test. */
const noPause = (script: readonly Step[]): boolean => script.every((s) => s.kind !== 'pause');

const runnable = (script: readonly Step[]): boolean => noRestart(script) && noPause(script);

const fixedNames = Object.keys(FIXED).filter((n) => runnable(FIXED[n]!)).sort();
const seedList = [0, 1, 2].filter((seed) => runnable(makeScript(seed, scriptVerbs())));

function normaliseAll(raws: readonly Raw[]): Outcome[] {
  const ids = new Ids();
  const built = (role: Parameters<typeof builtVerbs>[0]): string[] => builtVerbs(role);
  return raws.map((r) => ({
    exit: r.exit,
    out: lines(r.out).map((l) => normaliseLine(l, ids, built)),
    err: lines(r.err).map((l) => normaliseLine(l, ids, built)),
  }));
}

/**
 * The readback link fields as deviation X8's bridge note registers them: which stack carries the
 * link is presentation, so `circuitReady`, `circuitViaRelay`, `circuitAddrs`, `nonCircuitAddrs`
 * and `controlConnections` become one field here, `link`, up when the courier reports any address
 * or connection. Applied to all three runs in this test and nowhere else: the process differential
 * still compares the CoSys stack's fields exactly, as X8's readback table writes them.
 */
function linkForm(outcomes: readonly Outcome[]): Outcome[] {
  const upCount = (v: unknown): boolean =>
    v === '1+' || (typeof v === 'number' && v > 0);
  const map = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(map);
    if (typeof v !== 'object' || v === null) return v;
    const o = v as Record<string, unknown>;
    if (!('circuitReady' in o))
      return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, map(x)]));
    const {
      circuitReady: _ready,
      circuitViaRelay: _via,
      circuitAddrs,
      nonCircuitAddrs,
      controlConnections,
      ...rest
    } = o;
    const up = upCount(circuitAddrs) || upCount(nonCircuitAddrs) || upCount(controlConnections);
    return { ...(map(rest) as Record<string, unknown>), link: up ? 'up' : 'down' };
  };
  return outcomes.map((o) => ({
    exit: o.exit,
    out: o.out.map(map) as Outcome['out'],
    err: o.err.map(map) as Outcome['err'],
  }));
}

/** Runs one script on in-process daemons over one stack. */
async function runInProcess(
  stack: Stack,
  script: readonly Step[],
  party: string,
): Promise<Raw[]> {
  const scratch = mkdtempSync(join(tmpdir(), `vt-threeway-${stack}-`));
  const made = new Made(scratch);
  const dir = (label: Label): string => join(scratch, 'run', party, label);
  const mailboxes = new Mailboxes();
  const relay = stack === 'cosys' ? await startRelay(scratch) : null;
  // Scripts name bridge hosts by `.example` names only the fake bridges answer, on loopback:
  // in-process daemons reach them through this process's fetch, as the shim routes a daemon
  // process's calls in the process differential.
  const undoBridge = await routeBridgeHere();
  const daemons = new Map<Label, Daemon>();
  const shown = new Map<Label, string[]>();
  const results: Raw[] = [];
  try {
    const call = async (step: Extract<Step, { kind: 'call' }>): Promise<Raw> => {
      const flags = made.resolve(
        step.label,
        step.flags.map((f) =>
          f.startsWith(SHARE_PREFIX)
            ? join(dir('officer'), 'secrets', `${f.slice(SHARE_PREFIX.length)}.share`)
            : f,
        ),
      );
      let out = '';
      let err = '';
      const exit = await runCli([step.role, step.verb, '--peer', dir(step.label), ...flags], {
        out: (t) => void (out += t),
        err: (t) => void (err += t),
      });
      return { exit, out, err };
    };
    for (let at = 0; at < script.length; at++) {
      const step = script[at] as Step;
      if (step.kind === 'pause') throw new Error('a pause reached the three-way runner: selection failed');
      if (step.kind === 'start') {
        const token = (step.flags ?? []).includes('--accept-token-attestations');
        const posture = token ? 'test' : 'production';
        const captured: string[] = [`VT-DAEMON-POSTURE party=${party} posture=${posture}`];
        let code: number | null = null;
        const daemon = await runDaemon(
          {
            role: PEERS[step.label],
            label: step.label,
            party,
            peerDir: dir(step.label),
            relayEnv: join(scratch, 'relay.env'),
            posture,
            acceptTokenAttestations: token,
            relayReadyMs: 5000,
            stack,
          },
          {
            out: (line) => void captured.push(line),
            exit: () => {},
            ...(stack === 'cosys' ? {} : { relays: RELAYS, mailboxes }),
          },
        );
        if (daemon) daemons.set(step.label, daemon);
        else code = 1;
        shown.set(step.label, captured);
        const out = captured
          .filter((l) => /^VT-DAEMON-(POSTURE|READY|BOOT-FAILED)/.test(l))
          .join('\n');
        results.push({ exit: code ?? 0, out, err: '' });
        continue;
      }
      if (step.group !== undefined) {
        const group = groupAt(script, at);
        at += group.length - 1;
        const raws = await Promise.all(group.map((s) => call(s)));
        group.forEach((s, i) => made.saw(s, raws[i] as Raw));
        results.push(...raws);
        continue;
      }
      const raw = await call(step);
      made.saw(step, raw);
      results.push(raw);
      if (step.verb === 'stop' && raw.exit === 0) {
        const daemon = daemons.get(step.label);
        if (daemon) {
          await Promise.race([
            daemon.stopped,
            new Promise((_, reject) =>
              setTimeout(() => reject(new Error(`${step.label} did not stop`)), 30_000),
            ),
          ]);
          daemons.delete(step.label);
        }
      }
    }
    return results;
  } finally {
    undoBridge();
    for (const daemon of daemons.values()) await daemon.stop('three-way test');
    for (const daemon of daemons.values()) await daemon.stopped;
    relay?.kill('SIGTERM');
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** Compares two normalised runs step by step, naming the shortest failing prefix. */
function related(
  name: string,
  script: readonly Step[],
  want: readonly Outcome[],
  got: readonly Outcome[],
): void {
  for (let i = 0; i < Math.max(want.length, got.length); i++) {
    if (JSON.stringify(want[i]) !== JSON.stringify(got[i])) {
      const prefix = script
        .slice(0, i + 1)
        .map(
          (s, n) =>
            `  ${n}: ${s.kind === 'start' ? `start ${s.label}` : s.kind === 'pause' ? `pause ${s.ms} ms` : `${s.role} ${s.verb} @${s.label} ${s.flags.join(' ')}`}`,
        )
        .join('\n');
      throw new Error(
        `${name}: step ${i} differs\n${prefix}\nwant: ${JSON.stringify(want[i])}\ngot:  ${JSON.stringify(got[i])}`,
      );
    }
  }
}

const recorded = readTranscript<Transcript>(TRANSCRIPT_PATH);

async function threeWay(
  name: string,
  script: readonly Step[],
  recordedRun: {
    readonly script: readonly Step[];
    readonly scriptHash?: string;
    readonly outcomes: readonly Outcome[];
  },
  party: string,
): Promise<void> {
  // The answers are upstream's answers to the recorded argument lists; today's script must be
  // that script (items 1 and 2 of the 2026-12-14 note), or there is nothing to compare with.
  if (!jsonEquals(recordedRun.script, script) || recordedRun.scriptHash !== scriptHash(script))
    throw new Error(
      `the recorded answers for ${name} belong to another script: record again with npm run diff:record -w vt`,
    );
  const want = recordedRun.outcomes;
  const cosysRun = linkForm(normaliseAll(await runInProcess('cosys', script, party)));
  related(`${name} cosys vs upstream`, script, linkForm(want), cosysRun);
  const bridgeRun = linkForm(normaliseAll(await runInProcess('bridge', script, party)));
  related(`${name} bridge vs upstream`, script, linkForm(want), bridgeRun);
  related(`${name} bridge vs cosys`, script, cosysRun, bridgeRun);
}

test('the selection rule passes real scripts, so the three-way is not empty by construction', () => {
  expect(fixedNames.length).toBeGreaterThan(5);
  expect(seedList.length).toBeGreaterThan(0);
});

describeRecorded('the stacks bisimilar, three ways (plan 7.5)', () => {
  sayWhySkipped('the three-way differential');

  for (const name of fixedNames) {
    test(`fixed script ${name}`, { timeout: 600_000 }, async () => {
      const run = recorded?.fixed?.find((r) => r.name === name);
      if (!run) throw new Error(`no recorded upstream run for ${name}: run npm run diff:record -w vt`);
      await threeWay(name, FIXED[name]!, run, `cosys-diff-${name}`);
    });
  }

  for (const seed of seedList) {
    test(`seed ${seed}`, { timeout: 600_000 }, async () => {
      const run = recorded?.runs.find((r) => r.seed === seed);
      if (!run) throw new Error(`no recorded upstream run for seed ${seed}: run npm run diff:record -w vt`);
      await threeWay(`seed ${seed}`, makeScript(seed, scriptVerbs()), run, `cosys-diff-${seed}`);
    });
  }
});

describe('the three-way selection', () => {
  test('a restarted label and a pause are the only exclusions', () => {
    const start = (label: Label) => ({ kind: 'start' as const, label });
    const pause = { kind: 'pause' as const, label: 'officer' as Label, ms: 1 };
    expect(noRestart([start('officer'), start('officer')])).toBe(false);
    expect(noRestart([start('officer'), start('v1')])).toBe(true);
    expect(noPause([pause])).toBe(false);
    expect(noPause([start('officer')])).toBe(true);
  });
});
