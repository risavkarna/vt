/**
 * A peer and the one handler behind every door (ADR-0007 §1).
 *
 * The control endpoint (the `vt` command line), the in-process door the tests and an agent tool
 * use, and any later app all hand a verb call to `handle`. It looks the verb up in the role's
 * registry, runs it, and turns what happens into a reply. Doors differ only in how a call reaches
 * it, which is what the doors law (C3) checks.
 *
 * @module
 */

import type { Registry as Concepts, Rec } from '@cosys/meta';

import type { Attempts } from '../attempts';
import type { Cadre } from '../cadre';
import type { CourierBox } from '../boxes/courier';
import type { PoolWire } from '../pool-wire';
import type { StorageBox } from '../boxes/storage';
import type { Recents } from '../governance/recents';
import type { Owners } from '../owners';
import type { Vault } from '../vault';
import {
  VERBS_VERB,
  VERB_NAME,
  VerbError,
  type Answer,
  type Reply,
  type Role,
} from '../ctl/protocol';

/** What a peer knows about itself. Facts it holds come with track 1; this is its daemon state. */
export interface PeerInfo {
  readonly role: Role;
  readonly label: string;
  readonly peerId: string;
  /** This boot's number, from the boot records in the peer's directory. */
  readonly bootN: number;
  /** Whether this boot had to make the peer's node state afresh over an unreadable one. */
  readonly recreated: boolean;
  readonly acceptTokenAttestations: boolean;
  readonly startedAt: number;
  /** The party the peer runs for, and the posture it was started in. */
  readonly party: string;
  readonly posture: 'production' | 'test';
}

export interface Peer {
  readonly info: PeerInfo;
  /** Where this peer's records are held (ADR-0010 §1). */
  readonly storage: StorageBox;
  /**
   * The officer's private drafts: upstream's unsigned writes, kept on this peer alone until a person
   * signs them (ADR-0007, amendment of 2026-12-11; deviation X9). No courier reads this box.
   */
  readonly drafts: StorageBox;
  /** How this peer reaches other parties (ADR-0010 §1). */
  readonly courier: CourierBox;
  /** The concepts this peer's role holds: what its own writes may be (law H3). */
  readonly concepts: Concepts;
  /** This peer's membership of its networks: voter passes and joins (deviation X8). */
  readonly cadre: Cadre;
  /** The relay addresses a network this peer founds lists. */
  readonly relays: readonly string[];
  /** Where the person's private files go, 0700 (upstream's `secrets/` under the peer directory). */
  readonly secretsDir: string;
  /** The officer's key, sealed under the person's approval token (an authority peer). */
  readonly vault: Vault;
  /** The networks this peer knows, in upstream's recent order. */
  readonly recents: Recents;
  /** The voter's registration attempt (track 3). */
  readonly attempts: Attempts;
  /** Approval prompts this boot has made: each use of a key the token must open. */
  authPrompts: number;
  /** Network hashes this peer knows, most recent first. */
  readonly recentNetworks: readonly string[];
  /** The officer keys that own this peer's networks (an authority peer only). */
  /** The control database's owner keys: this device's own key once an authority join wires it. */
  readonly owners: Owners;
  /**
   * A reader of what the store adds: each call to the function it returns gives the records added
   * since that function's last call (`boxes/watched.ts`). A daemon's peer has it, so a verb can keep
   * an index across calls rather than reading the whole log on each.
   */
  readonly tap?: () => () => readonly Rec[];
  /** Hands what this peer holds of its networks to the peers it knows there (law C6). */
  readonly replicate?: () => Promise<void>;
  /** Has the next push offer a party records it said it lacks (`Replicator.reoffer`). */
  readonly reoffer?: (party: string, ids: readonly string[]) => void;
  /** The vote pool's traffic: the rendezvous on an officer's peer, the asker on a voter's. */
  readonly pool?: PoolWire;
  /** Asks the daemon to stop once the reply is written. */
  readonly stop: (reason: string) => void;
}

export type Verb = (peer: Peer, args: Answer) => Answer | Promise<Answer>;
export type Registry = Readonly<Record<string, Verb>>;

/** Runs one call through a role's registry: the same code whichever door the call came in by. */
export async function handle(
  peer: Peer,
  registry: Registry,
  role: string,
  verb: string,
  args: Answer,
): Promise<Reply> {
  const began = performance.now();
  const ms = (): number => Math.round(performance.now() - began);
  if (role !== peer.info.role)
    return { status: 400, body: { ok: false, error: { name: 'WrongRole' } } };
  if (!VERB_NAME.test(verb))
    return { status: 404, body: { ok: false, error: { name: 'NoSuchVerb' } } };
  if (verb === VERBS_VERB)
    return {
      status: 200,
      body: {
        ok: true,
        result: { role: peer.info.role, verbs: Object.keys(registry).sort() },
        ms: ms(),
      },
    };
  const run = Object.hasOwn(registry, verb) ? registry[verb] : undefined;
  if (!run) return { status: 404, body: { ok: false, error: { name: 'NoSuchVerb' } } };
  try {
    const result = await run(peer, args);
    const took = ms();
    // What the call wrote reaches the network's other peers before its reply (law C6), whichever
    // door it came in by.
    await peer.replicate?.();
    return { status: 200, body: { ok: true, result, ms: took } };
  } catch (e) {
    if (e instanceof VerbError)
      return { status: 500, body: { ok: false, error: e.view(), ms: ms() } };
    const name = e instanceof Error && e.name ? e.name : 'Error';
    return { status: 500, body: { ok: false, error: { name, chain: [name] }, ms: ms() } };
  }
}
