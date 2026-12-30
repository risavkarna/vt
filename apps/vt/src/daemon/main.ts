/**
 * A role daemon: one peer, its storage and courier boxes (ADR-0010), and its control endpoint.
 *
 * Boot order: take the directory's lock, read or make the peer key, add this boot's record, open
 * the storage box (SQLite in `store.sqlite`, append only, plan 1.2, unless `--stack bridge` opens
 * the bridge's Quereus box instead, ADR-0010), join the courier (the loopback relay, the bridge's
 * libp2p courier on that stack, unless the caller gives another), write the
 * control token, serve, and write `ctl.port` last, so a port file means the daemon is ready.
 *
 * A record the courier hands this peer whose concept its role does not declare is quarantined with
 * the reason (law H3, `arrival.ts`). Every other record goes through the same door as in the
 * in-process world (plan 1.3); a daemon is on no network until plan 2.1, so it is quarantined as
 * `this peer is on no network yet`. Either way it is kept, and read by no view.
 *
 * Stopping removes the port file first, then the token and the lock. Those three
 * files are local working state (ADR-0001 §4); the peer key and the boot records are never
 * rewritten or removed.
 *
 * The bin runs it as a process; the tests run it in-process with their own `exit` and `out`.
 *
 * @module
 */

import { mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import {
  bytesToHex,
  generateSigningKey,
  hexToBytes,
  randomBytes,
  signingPublicKey,
} from '@cosys/crypto';
import type { Rec } from '@cosys/meta';

import type { Arrival, CourierBox, Mailboxes } from '../boxes/courier';
import { bundleRecords } from '../bundles';
import { openCosysStorage, type OpenStorage } from '../boxes/stacks';
import { openWaiting, type WaitingBox } from '../boxes/waiting';
import { watched } from '../boxes/watched';
import { bridgeCourier, openBridgeStorage } from '../bridge/stacks';
import { dialRelay } from '../relay/client';
import { readRelayEnv, relayMultiaddr } from '../relay/wire';
import { Recents } from '../governance/recents';
import { userIdOf } from '../governance/found';
import { Owners } from '../owners';
import { IntakeKeys } from '../intake-keys';
import { Vault } from '../vault';
import {
  DRAFTS_FILE,
  LOCK_FILE,
  PORT_FILE,
  STORE_FILE,
  WAITING_FILE,
  TOKEN_FILE,
  type ExitCode,
} from '../ctl/protocol';
import { serveCtl } from '../ctl/server';
import { REGISTRIES } from '../verbs/common';
import { Attempts } from '../attempts';
import { Cadre } from '../cadre';
import { VOTE_BLOCK, VOTE_BLOCK_VOTER, key, sharedRegistry } from '../concepts';
import { PoolWire } from '../pool-wire';
import { CONCEPTS_FOR, arrivalDoor, type ArrivalDoor } from './arrival';
import { OfficerTree } from '../officer-tree';
import { Replicator } from '../replication';
import { blockIndexOf, held } from '../verbs/officer';
import { Counting } from './counting';
import { WITNESS_POLL_MS, WITNESS_SOON_MS, stampDue } from './witness';
import { handle, type Peer, type Registry } from './peer';
import type { StartOptions } from './start-args';

export interface DaemonDeps {
  readonly out: (line: string) => void;
  readonly exit: (code: ExitCode) => void;
  /** Overrides the role's registry (tests). */
  readonly registry?: Registry;
  /** Joins a courier other than the relay (the in-process tests use a `MemoryHub`). */
  readonly courier?: (party: string, onArrival: Arrival) => CourierBox | Promise<CourierBox>;
  /** The relay addresses a founded network lists, with a courier other than the relay (tests). */
  readonly relays?: readonly string[];
  /** Shared mailboxes for the bridge courier (in-process tests); a process daemon holds its own. */
  readonly mailboxes?: Mailboxes;
}

export interface Daemon {
  readonly peer: Peer;
  readonly registry: Registry;
  readonly stop: (reason: string) => Promise<void>;
  readonly stopped: Promise<string>;
}

const write = (path: string, text: string): void =>
  writeFileSync(path, text, { mode: 0o600, flag: 'wx' });

function lock(dir: string): string | null {
  const path = join(dir, LOCK_FILE);
  try {
    write(path, `${process.pid}\n`);
    return null;
  } catch {
    const pid = Number(readFileSync(path, 'utf8').trim());
    try {
      if (pid > 0) process.kill(pid, 0);
      return 'locked';
    } catch {
      unlinkSync(path); // the process that held it is gone
      return lock(dir);
    }
  }
}

/** The peer's own key: its public half is its courier address. */
function peerKey(dir: string): { readonly id: string; readonly secret: Uint8Array } {
  const path = join(dir, 'node', 'peer-key.json');
  mkdirSync(join(dir, 'node'), { recursive: true, mode: 0o700 });
  try {
    const held = JSON.parse(readFileSync(path, 'utf8')) as { secret: string };
    const secret = hexToBytes(held.secret);
    return { id: bytesToHex(signingPublicKey(secret)), secret };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('peer-key');
    const secret = generateSigningKey();
    write(path, `${JSON.stringify({ secret: bytesToHex(secret) })}\n`);
    return { id: bytesToHex(signingPublicKey(secret)), secret };
  }
}

export async function runDaemon(opts: StartOptions, deps: DaemonDeps): Promise<Daemon | null> {
  const began = Date.now();
  const { role, label, peerDir } = opts;
  const fail = (token: string): null => {
    deps.out(`VT-DAEMON-BOOT-FAILED role=${role} peer=${label} token=${token}`);
    deps.out(`VT-DAEMON-STOPPED role=${role} peer=${label} reason=boot-failed`);
    deps.exit(1);
    return null;
  };
  mkdirSync(peerDir, { recursive: true, mode: 0o700 });
  const locked = lock(peerDir);
  if (locked) return fail(locked);
  const unlock = (): void => unlinkSync(join(peerDir, LOCK_FILE));
  let peerId: string;
  let peerSecret: Uint8Array;
  try {
    ({ id: peerId, secret: peerSecret } = peerKey(peerDir));
  } catch {
    unlock();
    return fail('peer-key');
  }
  const bootN = readdirSync(peerDir).filter((f) => /^boot-\d+\.json$/.test(f)).length + 1;
  write(
    join(peerDir, `boot-${bootN}.json`),
    `${JSON.stringify({ bootN, role, label, at: new Date(began).toISOString() })}\n`,
  );

  // The stack selector (ADR-0010): the CoSys stack's SQLite files, or the bridge's Quereus boxes,
  // which keep their tables with this process in this slice (`src/bridge/stacks.ts`).
  const stack = opts.stack ?? 'cosys';
  let store: OpenStorage;
  let drafts: OpenStorage;
  try {
    store =
      stack === 'bridge'
        ? await openBridgeStorage(Date.now, join(peerDir, 'bridge-store.sqlite'))
        : openCosysStorage(join(peerDir, STORE_FILE));
  } catch {
    unlock();
    return fail('store');
  }
  try {
    drafts =
      stack === 'bridge'
        ? await openBridgeStorage(Date.now, join(peerDir, 'bridge-drafts.sqlite'))
        : openCosysStorage(join(peerDir, DRAFTS_FILE));
  } catch {
    store.close();
    unlock();
    return fail('store');
  }
  let waiting: WaitingBox;
  try {
    waiting = openWaiting(join(peerDir, WAITING_FILE));
  } catch {
    drafts.close();
    store.close();
    unlock();
    return fail('store');
  }
  // The replicator reads what the store added since its last push (`boxes/watched.ts`).
  const watching = watched(store.box);
  const storage = watching.box;
  const cadre = new Cadre(join(peerDir, 'cadre'), storage, sharedRegistry);
  cadre.feed = watching.tap();
  if (opts.posture === 'test') cadre.adminDelayMs = 0;
  // The intake public keys this officer holds, read again when its intake folder changes.
  const intake = new IntakeKeys(new Vault(peerDir).dir);
  // Read again when this process mints a key, and otherwise at most every half second: a stat for
  // every request the door checked cost a fifth of its time (2026-12-18).
  let mine = { at: -1, here: -1, checked: 0, keys: new Set<string>() };
  const sealedToMe = (pub: string): boolean => {
    const now = Date.now();
    const here = intake.mintedHere();
    if (here !== mine.here || now - mine.checked >= 500) {
      const at = intake.changedAt();
      if (at !== mine.at || here !== mine.here)
        mine = { at, here, checked: now, keys: new Set(intake.publics()) };
      else mine.checked = now;
    }
    return mine.keys.has(pub);
  };

  const door: ArrivalDoor = arrivalDoor(
    storage,
    CONCEPTS_FOR[role](),
    (u) => cadre.admitted(u),
    role !== 'officer',
    opts.posture === 'test' ? 0 : undefined,
    watching.tap(),
    // An officer reads a request sealed to its own intake key at peer-sync, as upstream does. One
    // sealed to another officer's key it takes at the door, as that officer's replica: without it,
    // the other officers' voters' paperwork waited at the door for ever, each arrival rechecking
    // the whole wait (2026-12-18, four officers on the network bench).
    role === 'officer'
      ? (r) => !sealedToMe(String((r.body as { sealedTo?: unknown }).sealedTo))
      : undefined,
    waiting,
  );
  let courierNow: CourierBox | null = null;
  const replicator = new Replicator(
    storage,
    () => (stopping ? null : courierNow),
    cadre,
    sharedRegistry,
    watching.drain,
    role === 'officer'
      ? new OfficerTree(join(peerDir, 'cadre', 'tree'), peerId, peerSecret, (p) =>
          cadre.through(p),
        )
      : undefined,
  );
  // A party the cadre just sent the whole shared log to as a join has it already: the replicator
  // need not hand it the same records again.
  cadre.onSynced = (party, ids) => replicator.synced(party, ids);
  // What the join door could not check goes on to the arrival door, as a pushed copy once did.
  cadre.onUnstored = (records) => door.arriveMany(records);
  const counting = new Counting(
    () => held(peer),
    () => blockIndexOf(peer),
  );
  const pool = new PoolWire(
    () => (stopping ? null : courierNow),
    Date.now,
    () => (role === 'officer' ? counting : null),
  );
  /** Brings the next sweep of unstamped blocks forward, on an officer's peer. */
  let witnessSoon: () => void = () => {};
  const isVote = (r: Rec): boolean =>
    r.concept === key(VOTE_BLOCK) || r.concept === key(VOTE_BLOCK_VOTER);
  /** One record's way in: the pool, then the cadre, then the door. True when it reached the door. */
  const enter = async (r: Rec, from?: string): Promise<boolean> => {
    if (await pool.take(r)) return false;
    if (replicator.take(r, from)) return false;
    if (await cadre.take(r)) return false;
    await door(r);
    if (isVote(r)) witnessSoon();
    return true;
  };
  const settleReplication = async (
    from: string | undefined,
    records: readonly Rec[],
  ): Promise<void> => {
    // Who sent a record holds it. It was sent back to its sender, so an officer's peer that hands
    // on what the other officers admit did that work twice (2026-12-30).
    if (from !== undefined)
      replicator.handedTo(
        from,
        records.map((r) => r.id),
      );
    // An officer's peer hands what one member wrote on to the others (law C6) before it acknowledges
    // the record, so a member's verb returns once every member reachable now holds what it wrote.
    // Only the hub waits, and only on a member's push: a member that waited too could wait on the
    // hub while the hub waits on it, and so could two officers that share intake (2026-12-18). A
    // sender the courier does not name is waited on, as before.
    if (cadre.hosts() && (from === undefined || replicator.waitsFor(from))) await replicator.push();
    else void replicator.push();
  };
  const onArrival: Arrival = async (r, from) => {
    // A bundle is several records in one courier message: each is taken as an ordinary arrival, in
    // order, and the door reads the store once for the set rather than once per record.
    const inner = bundleRecords(r);
    if (inner) {
      const toDoor: Rec[] = [];
      for (const x of inner) {
        if (await pool.take(x)) continue;
        if (await cadre.take(x)) continue;
        toDoor.push(x);
      }
      if (toDoor.length > 0) {
        await door.arriveMany(toDoor);
        if (toDoor.some(isVote)) witnessSoon();
        await settleReplication(from, toDoor);
      }
      return;
    }
    if (await enter(r, from)) await settleReplication(from, [r]);
  };
  /** A boot that fails after the store is open closes it and gives the lock back. */
  const release = (): void => {
    drafts.close();
    waiting.close();
    store.close();
    unlock();
  };

  let courier: CourierBox;
  let relays: readonly string[] = deps.relays ?? [];
  const relayBegan = Date.now();
  if (deps.courier) {
    try {
      courier = await deps.courier(peerId, onArrival);
    } catch {
      release();
      return fail('relay');
    }
  } else if (stack === 'bridge') {
    // Peers of one party find each other in the party's stack directory beside their state dirs.
    // No relay is dialed on this stack; a founding lists this node's own listen address, which
    // is the contact the directory announces for it.
    try {
      const joined = await bridgeCourier(
        join(dirname(peerDir), 'stack-directory'),
        opts.party,
        peerId,
        onArrival,
        deps.mailboxes,
      );
      courier = joined;
      relays = [joined.address];
    } catch {
      release();
      return fail('relay');
    }
  } else {
    const address = readRelayEnv(opts.relayEnv);
    if ('refused' in address) {
      release();
      return fail('relay-env');
    }
    relays = [relayMultiaddr(address)];
    try {
      courier = await dialRelay(address, peerId, onArrival, opts.relayReadyMs);
    } catch {
      release();
      return fail('relay');
    }
  }
  const relayReadyMs = Date.now() - relayBegan;
  cadre.courier = courier;
  courierNow = courier;

  let resolveStopped: (reason: string) => void = () => {};
  const stopped = new Promise<string>((r) => (resolveStopped = r));
  let stopping = false;
  const registry = deps.registry ?? REGISTRIES[role];
  let close: () => Promise<void> = async () => {};
  let witnessing: ReturnType<typeof setInterval> | undefined;
  let soon: ReturnType<typeof setTimeout> | undefined;
  const stop = async (reason: string): Promise<void> => {
    if (stopping) return;
    stopping = true;
    replicator.close();
    clearInterval(witnessing);
    clearTimeout(soon);
    for (const f of [PORT_FILE, TOKEN_FILE, LOCK_FILE]) {
      try {
        unlinkSync(join(peerDir, f));
      } catch {
        // already gone
      }
    }
    await close();
    await courier.close();
    drafts.close();
    waiting.close();
    store.close();
    deps.out(`VT-DAEMON-STOPPED role=${role} peer=${label} reason=${reason}`);
    resolveStopped(reason);
    deps.exit(0);
  };
  const vault = new Vault(peerDir);
  // A member this peer admits learns which officer admitted it, and seals its intake to it.
  cadre.me = () => {
    const pub = vault.publicKey();
    return pub === null ? null : userIdOf(pub);
  };
  const recents = new Recents(peerDir);
  // Upstream reopens every network it knows at boot, once it knows its officer.
  if (vault.publicKey() !== null) recents.booted();
  const peer: Peer = {
    info: {
      role,
      label,
      peerId,
      bootN,
      recreated: false,
      acceptTokenAttestations: opts.acceptTokenAttestations,
      startedAt: began,
      party: opts.party,
      posture: opts.posture,
    },
    storage,
    drafts: drafts.box,
    courier,
    cadre,
    concepts: CONCEPTS_FOR[role](),
    relays,
    secretsDir: join(peerDir, 'secrets'),
    vault,
    recents,
    attempts: new Attempts(peerDir),
    authPrompts: 0,
    get recentNetworks() {
      return recents.list();
    },
    owners: new Owners(peerDir),
    tap: () => watching.tap(),
    replicate: () => replicator.push(),
    reoffer: (party, ids) => replicator.reoffer(party, ids),
    pool,
    // The reply is written before the daemon goes.
    stop: (reason) => void setTimeout(() => void stop(reason), 50),
  };
  // An officer's peer is its elections' TSA double: it stamps polls closed when they are due (X3).
  if (role === 'officer') {
    let busy = false;
    const sweep = (): void => {
      if (busy || stopping) return;
      busy = true;
      void stampDue(peer)
        .then((n) => (n > 0 && !stopping ? replicator.push() : undefined))
        .catch(() => undefined)
        .finally(() => (busy = false));
    };
    witnessing = setInterval(sweep, WITNESS_POLL_MS);
    witnessing.unref();
    // A vote waits for its stamp to be told it counts, and one stamped after the close does not
    // count: a vote's arrival brings the next sweep forward.
    witnessSoon = () => {
      soon ??= setTimeout(() => {
        soon = undefined;
        sweep();
      }, WITNESS_SOON_MS);
      soon.unref();
    };
  }
  const token = bytesToHex(randomBytes(32));
  write(join(peerDir, TOKEN_FILE), `${token}\n`);
  const { server, port } = await serveCtl(
    token,
    (callerRole, verb, args) => handle(peer, registry, callerRole, verb, args),
    (verb, status, ms) => deps.out(`VT-CALL peer=${label} verb=${verb} status=${status} ms=${ms}`),
  );
  // A reply still being written (the `stop` verb's own) finishes first; only a connection
  // still busy after a grace period is cut.
  close = () =>
    new Promise((done) => {
      const cut = setTimeout(() => server.closeAllConnections(), 2000);
      server.close(() => {
        clearTimeout(cut);
        done();
      });
      server.closeIdleConnections();
    });
  write(join(peerDir, PORT_FILE), `${port}\n`);
  deps.out(
    `VT-DAEMON-READY role=${role} peer=${label} boot=${bootN} readyMs=${Date.now() - began} recreated=false relayReadyMs=${relayReadyMs}`,
  );
  return { peer, registry, stop, stopped };
}
