/**
 * C3, doors: for every input, every door gives the same answer (ADR-0007 §1). vt's doors today are
 * the command line over the control endpoint and the in-process door an agent tool or a test uses;
 * both hand the call to the one handler. The law draws calls of every role, built verb, malformed
 * verb and flag shape, and compares what is printed and the exit code, with bookkeeping times and
 * host measures normalised (ADR-0009). A write changes what the next call sees, so each door has a
 * twin set of daemons, and every call goes to both in the same order: the command line to one, the
 * in-process door to the other, each on the same state.
 */

import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { gen, jsonEquals, PenLog, targets } from '@cosys/meta';
import { afterAll, beforeAll, describe, expect } from 'vitest';

import { runCli, type Caller } from '../../src/cli/cli';
import { EXIT, ROLES, type Role } from '../../src/ctl/protocol';
import { handle } from '../../src/daemon/peer';
import { runDaemon, type Daemon } from '../../src/daemon/main';
import { userIdOf } from '../../src/governance/found';
import { startRelay } from '../../src/relay/server';
import { builtVerbs, deviationVerbs } from '../support/catalogue';
import { forAllAsync, keeps } from '../support/law';
import { routeBridgeHere } from '../diff/bridge';
import { Ids, lines, normaliseLine } from '../diff/normalise';
import { isCeremonyRequest } from '../../src/election/ceremony';
import { isReassociation } from '../../src/election/reassociation';
import { PairedBrowsers, stateOf } from '../../src/governance/pairing';
import { associationStateOf, statusOf } from '../../src/verbs/intake-ceremony';
import { challengesOf } from '../../src/verbs/registrants';
import { liveAssociations, registrantsOf } from '../../src/election/registrant';
import { networkByHash } from '../../src/verbs/officer';
import { liveInvitations } from '../../src/governance/invite';
import { liveKeys } from '../../src/verbs/user-keys';
import {
  AUTHORITY,
  groupAt,
  ELECTION,
  FIXED,
  TOUR_SEED,
  makeScript,
  type Step,
  FLAGS,
  ME8,
  NET,
  NEW_SHARE,
  ADDED_KEY,
  NO_KEY,
  NO_SLOT,
  SLOT,
  BROWSER,
  NO_BROWSER,
  OFFICER_NET,
  OFFICER_ELECTION,
  NO_AUTHORITY,
  NO_ELECTION,
  NO_ME8,
  NO_NET,
  PEERS,
  type Label,
  SHARE,
  SECRET_PREFIX,
  PRIVATE_FILE_PREFIX,
  REQUEST,
  PENDING_REQUEST,
  NO_REQUEST,
  REGISTRANT,
  NO_REGISTRANT,
  NONCE,
  NO_NONCE,
  DEVICE,
  NO_DEVICE,
  REASSOCIATION,
  NO_REASSOCIATION,
  writePrivateFile,
  SHARE_PREFIX,
  TOKEN,
  VERB_FLAGS,
  verbPool,
  FLOW,
  BALLOT,
  NO_BALLOT,
  REVISION,
  REVISION_FILE,
  RELAYS,
  RELAYS_FILE,
} from '../diff/script';

/** The peer a drawn call of each role goes to; the written-out scripts name their peers. */
const LABEL: Record<Role, Label> = { officer: 'officer', keyholder: 'kh-a', voter: 'v1' };
const LABELS = Object.keys(PEERS) as Label[];

/** Each door's twin: the command line's daemons and the in-process door's. */
type Twin = 'cli' | 'door';
const TWINS: readonly Twin[] = ['cli', 'door'];

let scratch = '';
let tokenFile = '';
let revisionFile = '';
let relaysFile = '';
const daemons = new Map<Twin, Map<Label, Daemon>>(TWINS.map((t) => [t, new Map()]));
let closeRelay: () => void = () => {};
let generation = 0;
let unrouteBridge: () => void = () => {};

beforeAll(async () => {
  // The daemons run here, so this process's calls to a script's bridge go to the fake bridges.
  unrouteBridge = await routeBridgeHere();
  scratch = mkdtempSync(join(tmpdir(), 'vt-doors-'));
  const { address, stop } = await startRelay('doorsrelay0000000000', 0);
  closeRelay = () => void stop();
  tokenFile = join(scratch, 'officer.token');
  writeFileSync(tokenFile, `${'ab'.repeat(32)}\n`, { mode: 0o600 });
  revisionFile = join(scratch, 'revision.json');
  writeFileSync(revisionFile, REVISION_FILE, { mode: 0o600 });
  relaysFile = join(scratch, 'relays.txt');
  writeFileSync(relaysFile, RELAYS_FILE, { mode: 0o600 });
  const relayEnv = join(scratch, 'relay.env');
  writeFileSync(
    relayEnv,
    `RELAY_MULTIADDR=/ip4/127.0.0.1/tcp/${address.port}/p2p/${address.relayId}\n`,
    { mode: 0o600 },
  );
  await bootAll();
});

/** Boots every role on both twins, in the directories of the current generation. */
async function bootAll(acceptTokenAttestations = false): Promise<void> {
  for (const twin of TWINS)
    for (const label of LABELS) {
      const role = PEERS[label];
      const d = await runDaemon(
        {
          role,
          label,
          party: 'cosys-doors',
          peerDir: dirOf(label, twin),
          relayEnv: join(scratch, 'relay.env'),
          posture: 'production',
          acceptTokenAttestations: role === 'officer' && acceptTokenAttestations,
          relayReadyMs: 5000,
        },
        { out: () => {}, exit: () => {} },
      );
      if (!d) throw new Error(`${twin} ${label} did not boot`);
      daemons.get(twin)?.set(label, d);
    }
}

/**
 * Stops every daemon and boots fresh ones in new directories, so a written-out script starts from
 * empty peers as it does in the live record, whatever the scripts before it left behind.
 */
async function rebootAll(acceptTokenAttestations = false): Promise<void> {
  for (const twin of daemons.values()) {
    for (const d of twin.values()) await d.stop('test');
    twin.clear();
  }
  generation += 1;
  await bootAll(acceptTokenAttestations);
}

afterAll(async () => {
  for (const twin of daemons.values()) for (const d of twin.values()) await d.stop('test');
  closeRelay();
  unrouteBridge();
  rmSync(scratch, { recursive: true, force: true });
});

const dirOf = (label: Label, twin: Twin = 'cli'): string =>
  join(scratch, 'run', `g${generation}`, `cosys-doors-${twin}`, label);
const daemonOf = (label: Label, twin: Twin): Daemon | undefined => daemons.get(twin)?.get(label);

/** The in-process door: straight into the handler of the daemon whose directory was named. A peer
 * with no daemon running is unreachable through it too. */
const inProcess: Caller = async (dir, role, verb, args) => {
  const owner = LABELS.find((l) => dirOf(l, 'door') === dir);
  const d = owner && daemonOf(owner, 'door');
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
interface Drawn {
  readonly peer: Label;
  readonly role: Role;
  readonly verb: string;
  readonly flags: readonly string[];
}
/**
 * A call of any role, verb and flags. As in the differential scripts (`../diff/script.ts`), a verb
 * with its own flags goes to its role's peer three times in four, so its answers come up and not
 * only its refusals; only the officer has such verbs yet.
 */
const calls = (r: () => number): Drawn => {
  let at = gen.pick(ROLES)(r);
  let role = r() < 0.8 ? at : gen.pick(ROLES)(r);
  const verb = gen.pick(verbs)(r);
  const own = VERB_FLAGS[verb];
  if (own && r() < 0.75) at = role = 'officer';
  const flags = own && r() < 0.6 ? gen.pick(own)(r) : gen.pick(FLAGS)(r);
  return { peer: LABEL[at], role, verb, flags };
};

/** The id prefix of a twin's officer, once its first `found` has made its key. */
const me8 = (twin: Twin): string => {
  const pub = daemonOf('officer', twin)?.peer.vault.publicKey();
  return pub ? userIdOf(pub).slice(0, 8) : NO_ME8;
};

/** A twin's officer's latest election, as its store holds it. */
async function latestElection(twin: Twin): Promise<string> {
  const d = daemonOf('officer', twin);
  const all = d ? await d.peer.storage.log() : [];
  const last = all
    .filter((r) => r.concept === 'election_proposal@1')
    .sort((a, b) => b.stamp - a.stamp)[0];
  return last ? String((last.body as { election: unknown }).election) : NO_ELECTION;
}

/** A file in a twin's own private `secrets` directory, made 0700 on first use. */
function secretOf(twin: Twin, name: string): string {
  const dir = join(scratch, `g${generation}`, `secrets-${twin}`, 'secrets');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return join(dir, name);
}

/** The primary authority of the network an officer twin opened last, as `authority-id` names it. */
async function lastAuthority(twin: Twin): Promise<string> {
  const d = daemonOf('officer', twin);
  const hash = d?.peer.recentNetworks[0];
  if (!d || hash === undefined) return NO_AUTHORITY;
  const net = networkByHash(PenLog.of(await d.peer.storage.log()), hash);
  const authority = (net?.body as { authority?: unknown } | undefined)?.authority;
  return typeof authority === 'string' ? authority.slice(0, 8) : NO_AUTHORITY;
}

/** A twin's officer's latest ballot, as its store holds it. */
async function latestBallot(twin: Twin): Promise<string> {
  const d = daemonOf('officer', twin);
  const all = d ? await d.peer.storage.log() : [];
  const last = all
    .filter((r) => r.concept === 'ballot_proposal@1')
    .sort((a, b) => b.stamp - a.stamp)[0];
  return last ? String((last.body as { ballot: unknown }).ballot) : NO_BALLOT;
}

/**
 * `$request` as the officer twin's latest `registrations` read would name it in the written-out
 * scripts: its authority's oldest pending request, or its oldest once none is pending. It is
 * `$request-pending` too, which names the pending one the runner saw.
 */
async function firstRequest(twin: Twin, authority8: string): Promise<string> {
  const d = daemonOf('officer', twin);
  if (!d) return NO_REQUEST;
  const all = PenLog.of(await d.peer.storage.log());
  const mine = all
    .records()
    .filter(isCeremonyRequest)
    .filter((r) => {
      const p = all.get(targets(r, 'of')[0] ?? '');
      return String((p?.body as { authority?: unknown } | undefined)?.authority).startsWith(
        authority8,
      );
    })
    .sort((a, b) => a.stamp - b.stamp || (a.id < b.id ? -1 : 1));
  const first = mine.find((r) => statusOf(all, r) === 'p') ?? mine[0];
  return first ? first.body.registrant : NO_REQUEST;
}

/** A twin's officer's first registrant by id, first open challenge by nonce, and first device. */
async function firstRoster(
  twin: Twin,
): Promise<{ registrant: string; nonce: string; device: string; reassociation: string }> {
  const d = daemonOf('officer', twin);
  if (!d)
    return {
      registrant: NO_REGISTRANT,
      nonce: NO_NONCE,
      device: NO_DEVICE,
      reassociation: NO_REASSOCIATION,
    };
  const all = PenLog.of(await d.peer.storage.log());
  const ids = [...registrantsOf(all).keys()].sort();
  // The first pending re-association, else the newest: what the officer lists and the voter made.
  const asked = all
    .records()
    .filter(isReassociation)
    .sort((a, b) => a.stamp - b.stamp || (a.id < b.id ? -1 : 1));
  const reassociation =
    asked.find((r) => associationStateOf(all, r).status === 'p') ?? asked[asked.length - 1];
  return {
    reassociation: reassociation?.body.request ?? NO_REASSOCIATION,
    registrant: ids[0] ?? NO_REGISTRANT,
    nonce: challengesOf(all)[0]?.r.body.nonce ?? NO_NONCE,
    device: liveAssociations(all)[0]?.body.deviceKey.slice(-8) ?? NO_DEVICE,
  };
}

/**
 * `$slot` on a twin: its first live officer invitation by name, then by when it was made. Slots are
 * random, so two twins holding several invitations to one name would each pick a different one by
 * slot, and a cancel or resend would then reach different invitations on the two doors.
 */
async function firstSlot(twin: Twin): Promise<string> {
  const d = daemonOf('officer', twin);
  const hash = d?.peer.recentNetworks[0];
  if (!d || hash === undefined) return NO_SLOT;
  const log = PenLog.of(await d.peer.storage.log());
  const authority = (networkByHash(log, hash)?.body as { authority?: unknown } | undefined)
    ?.authority;
  if (typeof authority !== 'string') return NO_SLOT;
  const records = [...log.records(), ...(await d.peer.drafts.log())];
  const rows = liveInvitations(records, authority, Date.now()).sort(
    (a, b) =>
      String((a.body as { name: unknown }).name).localeCompare(
        String((b.body as { name: unknown }).name),
      ) ||
      a.stamp - b.stamp ||
      (a.id < b.id ? -1 : 1),
  );
  return rows[0]?.id ?? NO_SLOT;
}

/** `$browser` as a twin's `paired-browsers` would name it: its officer's newest pairing still listed. */
function newestBrowser(twin: Twin): string {
  const now = Date.now();
  const rows = new PairedBrowsers(dirOf('officer', twin))
    .list()
    .filter((e) => stateOf(e, now) !== null)
    .sort((a, b) => b.mintedAt - a.mintedAt);
  return rows[0]?.nonce ?? NO_BROWSER;
}

/** `$added-key` as a twin makes it: its officer's newest live key that neither signs nor recovers. */
async function addedKey(twin: Twin): Promise<string> {
  const d = daemonOf('officer', twin);
  const pub = d?.peer.vault.publicKey();
  if (!d || !pub) return NO_KEY;
  const special = new Set([pub, d.peer.vault.recoveryPublicKey()]);
  const me = userIdOf(pub);
  const all = await d.peer.storage.log();
  const keys = all
    .filter((r) => r.concept === 'user_key@1' && (r.body as { user: unknown }).user === me)
    .map((r) => String((r.body as { network: unknown }).network));
  const found = [...new Set(keys)].flatMap((n) =>
    liveKeys(all, me, n, Date.now()).filter(
      (k) => !special.has(String((k.body as { key: unknown }).key)),
    ),
  );
  const last = found.sort((a, b) => a.stamp - b.stamp).at(-1);
  return last ? String((last.body as { key: unknown }).key).slice(-8) : NO_KEY;
}

/** Each twin's share files, of this generation: the paths its calls named. */
const shares = new Map<string, string[]>();
function newShare(twin: Twin): string {
  const k = `g${generation}-${twin}`;
  const named = shares.get(k) ?? [];
  const path = secretOf(twin, `${named.length + 1}.share`);
  shares.set(k, [...named, path]);
  return path;
}

/** The share file a twin wrote last, of those its calls named. */
const lastShare = (twin: Twin): string =>
  [...(shares.get(`g${generation}-${twin}`) ?? [])].reverse().find((p) => existsSync(p)) ??
  secretOf(twin, 'none.share');

/**
 * A call as one twin gets it: its peer's directory, and `$token`, `$net`, `$me8`, `$election` and
 * `$authority` as that twin makes them: the officer's token file, its latest network, its officer's
 * id prefix, its latest election and that network's authority.
 */
const made = async ({ peer, role, verb, flags }: Drawn, twin: Twin): Promise<string[]> => {
  const election = await latestElection(twin);
  const authority = await lastAuthority(twin);
  const ballot = await latestBallot(twin);
  const request = await firstRequest(twin, authority);
  const roster = await firstRoster(twin);
  const slot = await firstSlot(twin);
  const added = await addedKey(twin);
  return [
    role,
    verb,
    '--peer',
    dirOf(peer, twin),
    ...flags.map((f) =>
      f === TOKEN
        ? tokenFile
        : f === NET || f === OFFICER_NET
          ? (daemonOf('officer', twin)?.peer.recentNetworks[0] ?? NO_NET)
          : f === ME8
            ? me8(twin)
            : f === ELECTION || f === OFFICER_ELECTION
              ? election
              : f === AUTHORITY
                ? authority
                : f === BALLOT
                  ? ballot
                  : f === RELAYS
                    ? relaysFile
                    : f === REVISION
                      ? revisionFile
                      : f === REQUEST || f === PENDING_REQUEST
                        ? request
                        : f === REGISTRANT
                          ? roster.registrant
                          : f === NONCE
                            ? roster.nonce
                            : f === DEVICE
                              ? roster.device
                              : f === REASSOCIATION
                                ? roster.reassociation
                                : f === ADDED_KEY
                                  ? added
                                  : f === BROWSER
                                    ? newestBrowser(twin)
                                    : f === SLOT
                                      ? slot
                                      : f === NEW_SHARE
                                        ? newShare(twin)
                                        : f === SHARE
                                          ? lastShare(twin)
                                          : f.startsWith(SECRET_PREFIX)
                                            ? secretOf(twin, f.slice(SECRET_PREFIX.length))
                                            : f.startsWith(SHARE_PREFIX)
                                              ? join(
                                                  dirOf('officer', twin),
                                                  'secrets',
                                                  `${f.slice(SHARE_PREFIX.length)}.share`,
                                                )
                                              : f.startsWith(PRIVATE_FILE_PREFIX)
                                                ? writePrivateFile(
                                                    secretOf(
                                                      twin,
                                                      f.slice(PRIVATE_FILE_PREFIX.length),
                                                    ),
                                                    f.slice(PRIVATE_FILE_PREFIX.length),
                                                  )
                                                : f,
    ),
  ];
};

describe('doors', () => {
  keeps(
    'C3',
    'the command line and the in-process door give the same answer for every call',
    async () => {
      const answered = new Set<string>();
      /** Every verb a call reached through both doors, answered or refused. */
      const reached = new Set<string>();
      // The happy path first, so the verbs that need an election answer through both doors too.
      // Then a change that stays pending, so cancelling it answers too.
      const path: (readonly [string, number])[] = [
        ...FLOW.map((v) => [v, 0] as const),
        ['propose-admin', 3],
        ['cancel-admin-change', 0],
        // The registered deviations (verbs.md status `deviation`): reached on every run.
        ...deviationVerbs().map((v) => [v, 0] as const),
      ];
      for (const [verb, n] of path) {
        const drawn: Drawn = {
          peer: 'officer',
          role: 'officer',
          verb,
          flags: VERB_FLAGS[verb]?.[n] ?? [],
        };
        const cli = await through(await made(drawn, 'cli'));
        reached.add(verb);
        if ((cli as { exit: number }).exit === EXIT.PASS) answered.add(verb);
        expect(jsonEquals(cli, await through(await made(drawn, 'door'), inProcess)), verb).toBe(
          true,
        );
      }
      const runs = await forAllAsync(
        'C3 doors agree',
        calls,
        async (drawn) => {
          const cli = await through(await made(drawn, 'cli'));
          reached.add(drawn.verb);
          if ((cli as { exit: number }).exit === EXIT.PASS) answered.add(drawn.verb);
          return jsonEquals(cli, await through(await made(drawn, 'door'), inProcess));
        },
        { seed: 1, runs: 600 },
      );
      expect(runs).toBe(600);
      // Scripts, call by call, reach answers the draws seldom do.
      // The written-out scripts, and the happy path and administration tour the runner writes.
      const built = [...new Set(ROLES.flatMap((r) => builtVerbs(r)))];
      const scripts: [string, readonly Step[]][] = [
        ['flow', makeScript(0, built)],
        ['tour', makeScript(TOUR_SEED, built)],
        ...Object.entries(FIXED),
      ];
      for (const [name, script] of scripts) {
        // A script's officer may start in test posture, accepting token attestations.
        await rebootAll(
          script.some(
            (x) =>
              x.kind === 'start' &&
              x.label === 'officer' &&
              (x.flags ?? []).includes('--accept-token-attestations'),
          ),
        );
        const began: number[] = [];
        for (let at = 0; at < script.length; at++) {
          const step = script[at] as Step;
          began[at] = Date.now();
          // A pause waits for an election's clock, as the runner does (script `voted`).
          if (step.kind === 'pause') {
            const from = step.since === undefined ? Date.now() : (began[step.since] ?? Date.now());
            await new Promise((r) => setTimeout(r, Math.max(0, from + step.ms - Date.now())));
            continue;
          }
          if (step.kind !== 'call' || step.verb === 'stop') continue;
          // Calls of one group run at once on each twin, as voters pooling together do.
          const group = step.group === undefined ? [step] : groupAt(script, at);
          at += group.length - 1;
          const drawn = group.map((s): Drawn => ({
            peer: s.label,
            role: s.role,
            verb: s.verb,
            flags: s.flags,
          }));
          const cli = await Promise.all(drawn.map(async (d) => through(await made(d, 'cli'))));
          const door = await Promise.all(
            drawn.map(async (d) => through(await made(d, 'door'), inProcess)),
          );
          group.forEach((s, i) => {
            expect(jsonEquals(cli[i], door[i]), `script ${name}: ${s.verb}`).toBe(true);
            reached.add(s.verb);
            if ((cli[i] as { exit: number }).exit === EXIT.PASS) answered.add(s.verb);
          });
        }
      }
      // The law has teeth only if the draws reached every verb's answer, not just its refusals.
      // A registered deviation is held to being reached through both doors: its answer differs
      // from upstream's by registration, and X11's answer is a refusal by design.
      const all = [...new Set(verbs.filter((v) => /^[a-z-]+$/.test(v) && v !== 'nope'))].sort();
      const deviations = new Set(deviationVerbs());
      expect([...answered].filter((v) => !deviations.has(v)).sort()).toEqual(
        all.filter((v) => !deviations.has(v)),
      );
      expect([...deviations].filter((v) => !reached.has(v))).toEqual([]);
    },
    // The release script waits for its election's release window, about 4.5 minutes, then three
    // more for certification, script `voted` 100 s for its voting window and script `pooled`
    // about 11 minutes, to its certification.
    2_400_000,
  );

  keeps(
    'C3',
    'stop through either door stops the daemon, and then neither door reaches it',
    async () => {
      const stop = async (twin: Twin, call?: Caller): Promise<void> => {
        const officer = daemonOf('officer', twin);
        if (!officer) throw new Error('no officer');
        expect(await through(['officer', 'stop', '--peer', dirOf('officer', twin)], call)).toEqual({
          exit: EXIT.PASS,
          out: [{ stopping: true }],
          err: [],
        });
        await officer.stopped;
        daemons.get(twin)?.delete('officer');
      };
      await stop('cli');
      await stop('door', inProcess);
      const after = await through(['officer', 'readback', '--peer', dirOf('officer', 'cli')]);
      expect(after).toEqual(
        await through(['officer', 'readback', '--peer', dirOf('officer', 'door')], inProcess),
      );
      expect(after).toEqual({
        exit: EXIT.UNREACHABLE,
        out: [],
        err: [{ error: { name: 'Unreachable', code: 'no-port-file' } }],
      });
    },
  );
});
