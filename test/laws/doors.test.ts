/**
 * C3, doors: for every input, every door gives the same answer (ADR-0007 §1). vt's doors today are
 * the command line over the control endpoint and the in-process door an agent tool or a test uses;
 * both hand the call to the one handler. The law draws calls of every role, built verb, malformed
 * verb and flag shape, runs each through both doors on the same daemon, and compares what is
 * printed and the exit code, with bookkeeping times and host measures normalised (ADR-0009).
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { gen, jsonEquals } from '@cosys/meta';
import { afterAll, beforeAll, describe, expect } from 'vitest';

import { runCli, type Caller } from '../../src/cli/cli';
import { EXIT, ROLES, type Role } from '../../src/ctl/protocol';
import { handle } from '../../src/daemon/peer';
import { runDaemon, type Daemon } from '../../src/daemon/main';
import { startRelay } from '../../src/relay/server';
import { builtVerbs } from '../support/catalogue';
import { forAllAsync, keeps } from '../support/law';
import { Ids, lines, normaliseLine } from '../diff/normalise';
import {
  ELECTION,
  FLAGS,
  NET,
  NO_ELECTION,
  NO_NET,
  TOKEN,
  VERB_FLAGS,
  verbPool,
} from '../diff/script';

const LABEL: Record<Role, string> = { officer: 'officer', keyholder: 'kh-a', voter: 'v1' };

let scratch = '';
let tokenFile = '';
const daemons = new Map<Role, Daemon>();
let closeRelay: () => void = () => {};

beforeAll(async () => {
  scratch = mkdtempSync(join(tmpdir(), 'vt-doors-'));
  const { address, stop } = await startRelay('doorsrelay0000000000', 0);
  closeRelay = () => void stop();
  tokenFile = join(scratch, 'officer.token');
  writeFileSync(tokenFile, `${'ab'.repeat(32)}\n`, { mode: 0o600 });
  const relayEnv = join(scratch, 'relay.env');
  writeFileSync(
    relayEnv,
    `RELAY_MULTIADDR=/ip4/127.0.0.1/tcp/${address.port}/p2p/${address.relayId}\n`,
    { mode: 0o600 },
  );
  for (const role of ROLES) {
    const d = await runDaemon(
      {
        role,
        label: LABEL[role],
        party: 'cosys-doors',
        peerDir: join(scratch, 'run', 'cosys-doors', LABEL[role]),
        relayEnv,
        posture: 'production',
        acceptTokenAttestations: false,
        relayReadyMs: 5000,
      },
      { out: () => {}, exit: () => {} },
    );
    if (!d) throw new Error(`${role} did not boot`);
    daemons.set(role, d);
  }
});

afterAll(async () => {
  for (const d of daemons.values()) await d.stop('test');
  closeRelay();
  rmSync(scratch, { recursive: true, force: true });
});

const dirOf = (role: Role): string => join(scratch, 'run', 'cosys-doors', LABEL[role]);

/** The in-process door: straight into the handler of the daemon whose directory was named. A peer
 * with no daemon running is unreachable through it too. */
const inProcess: Caller = async (dir, role, verb, args) => {
  const owner = ROLES.find((r) => dirOf(r) === dir);
  const d = owner && daemons.get(owner);
  if (!d)
    return { status: 0, body: { ok: false, error: { name: 'Unreachable', code: 'no-port-file' } } };
  return handle(d.peer, d.registry, role, verb, args);
};

async function through(argv: readonly string[], call?: Caller): Promise<unknown> {
  let out = '';
  let err = '';
  const exit = await runCli(
    argv,
    { out: (t) => void (out += t), err: (t) => void (err += t) },
    call ? { call } : {},
  );
  const ids = new Ids();
  const built = (r: Role): string[] => builtVerbs(r);
  return {
    exit,
    out: lines(out).map((l) => normaliseLine(l, ids, built)),
    err: lines(err).map((l) => normaliseLine(l, ids, built)),
  };
}

const verbs = verbPool([...new Set(ROLES.flatMap((r) => builtVerbs(r)))]).filter(
  (v) => v !== 'stop',
);
const calls = (r: () => number): string[] => {
  let peer = gen.pick(ROLES)(r);
  let role = r() < 0.8 ? peer : gen.pick(ROLES)(r);
  const verb = gen.pick(verbs)(r);
  const own = VERB_FLAGS[verb];
  // A verb with its own flags goes to the officer three times in four, as in the runner's scripts,
  // so its answers come up and not only its refusals. Only the officer has such verbs yet.
  if (own && r() < 0.75) peer = role = 'officer';
  const flags = own && r() < 0.6 ? gen.pick(own)(r) : gen.pick(FLAGS)(r);
  return [role, verb, '--peer', dirOf(peer), ...flags];
};

/** The officer's latest election, as its store holds it. */
async function latestElection(): Promise<string> {
  const d = daemons.get('officer');
  const all = d ? await d.peer.storage.log() : [];
  const last = all
    .filter((r) => r.concept === 'election_proposal@1')
    .sort((a, b) => b.stamp - a.stamp)[0];
  return last ? String((last.body as { election: unknown }).election) : NO_ELECTION;
}

/** A call's `$token`, `$net` and `$election` as this run makes them. */
const made = async (argv: readonly string[]): Promise<string[]> => {
  const election = await latestElection();
  return argv.map((f) =>
    f === TOKEN
      ? tokenFile
      : f === NET
        ? (daemons.get('officer')?.peer.recentNetworks[0] ?? NO_NET)
        : f === ELECTION
          ? election
          : f,
  );
};

/**
 * Each call runs twice, so a write's second run sees the first one's record: a count of what is
 * written (`create-election`'s `electionCount`) is one more the second time, by the law's own
 * construction and not by the door. It is left out of the comparison; the differential runner
 * compares it with upstream's.
 */
const written = (outcome: unknown): unknown =>
  JSON.parse(JSON.stringify(outcome), (k: string, v: unknown) =>
    k === 'electionCount' ? undefined : v,
  );

describe('doors', () => {
  keeps(
    'C3',
    'the command line and the in-process door give the same answer for every call',
    async () => {
      const answered = new Set<string>();
      const runs = await forAllAsync(
        'C3 doors agree',
        calls,
        async (drawn) => {
          const argv = await made(drawn);
          const cli = await through(argv);
          if ((cli as { exit: number }).exit === EXIT.PASS) answered.add(argv[1] as string);
          return jsonEquals(written(cli), written(await through(argv, inProcess)));
        },
        { seed: 1, runs: 300 },
      );
      expect(runs).toBe(300);
      // The law has teeth only if the draws reached every verb's answer, not just its refusals.
      expect([...answered].sort()).toEqual(
        [...new Set(verbs.filter((v) => /^[a-z-]+$/.test(v) && v !== 'nope'))].sort(),
      );
    },
  );

  keeps(
    'C3',
    'stop through either door stops the daemon, and then neither door reaches it',
    async () => {
      const officer = daemons.get('officer');
      if (!officer) throw new Error('no officer');
      expect(await through(['officer', 'stop', '--peer', dirOf('officer')], inProcess)).toEqual({
        exit: EXIT.PASS,
        out: [{ stopping: true }],
        err: [],
      });
      await officer.stopped;
      daemons.delete('officer');
      const after = await through(['officer', 'readback', '--peer', dirOf('officer')]);
      expect(after).toEqual(
        await through(['officer', 'readback', '--peer', dirOf('officer')], inProcess),
      );
      expect(after).toEqual({
        exit: EXIT.UNREACHABLE,
        out: [],
        err: [{ error: { name: 'Unreachable', code: 'no-port-file' } }],
      });
    },
  );
});
