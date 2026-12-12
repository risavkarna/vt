/**
 * A peer's membership of its networks (deviation X8): what upstream keeps in a cadre's control
 * database, vt keeps as the peer's own local state, never replicated (ADR-0001 §4).
 *
 * An officer's peer mints a voter join pass (`mint`): a one-key pass, written once as
 * `cadre/invites/<key>.json`. Upstream's mint asks no token, as the app's mint card has no
 * presence prompt, so the pass is the peer's own and no record is signed for it, as a cadre
 * invitation is not a row of the network.
 *
 * A voter's peer joins (`join`) by sending the officer's peer a join request signed with the pass's
 * secret half, over the courier. The officer's peer admits it while the pass runs and has uses
 * left, writes the member once as `cadre/members/<network hash>/<user>.json`, and sends back the
 * network's shared records, then a word that it is done. The voter's peer takes the records only if
 * the founding ones hash to the digest its code names, and stores them through a door whose
 * directory is the network's own keys, so every record is checked as any arrival is (plan 1.3).
 *
 * Requests and answers are messages, not records of a network: they never reach a store.
 *
 * @module
 */

import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { bytesToHex, generateSigningKey, signingPublicKey, hexToBytes } from '@cosys/crypto';
import { PenLog, type Rec, type Registry as Concepts } from '@cosys/meta';

import type { CourierBox } from './boxes/courier';
import type { StorageBox } from './boxes/storage';
import { USER_KEY, key } from './concepts';
import { Door } from './door';
import {
  VOTER_INVITE_LIFETIME_MS,
  VOTER_INVITE_USES,
  digestOf,
  foundingOf,
  type JoinCode,
} from './governance/join-code';
import { record } from './records';
import { Directory, Signer, signatureRefusal } from './signing';

export const JOIN_REQUEST = 'cosys-join-request';
export const JOIN_ANSWER = 'cosys-join-answer';

type Body = Readonly<Record<string, unknown>>;
const bodyOf = (r: Rec): Body => r.body as Body;
const passHolder = (passKey: string): string => `join-pass/${passKey}`;

interface Pass {
  readonly networkHash: string;
  readonly key: string;
  readonly expiresAt: number;
  readonly uses: number;
}

/** How a join ended, in upstream's outcome words. */
export type Joined =
  | {
      readonly ok: true;
      readonly outcome: 'joined';
      readonly admittedVia: 'redeemed' | 'already-member';
    }
  | { readonly ok: false; readonly reason: string };

interface Waiting {
  readonly records: Rec[];
  readonly done: (answer: Body) => void;
}

/** The party a member address names: its last `/p2p/` segment. */
export const partyOf = (address: string): string => address.split('/p2p/').pop() ?? '';

export class Cadre {
  courier: CourierBox | null = null;
  private readonly waiting = new Map<string, Waiting>();

  constructor(
    private readonly dir: string,
    private readonly storage: StorageBox,
    /** The concepts a joining peer takes; an officer sends only these. */
    private readonly shared: () => Concepts,
    private readonly now: () => number = Date.now,
  ) {}

  private write(path: string, x: unknown): boolean {
    mkdirSync(join(path, '..'), { recursive: true, mode: 0o700 });
    try {
      writeFileSync(path, `${JSON.stringify(x)}\n`, { mode: 0o600, flag: 'wx' });
      return true;
    } catch (e) {
      if ((e as { code?: unknown }).code === 'EEXIST') return false;
      throw e;
    }
  }

  /** The party a member of a network was admitted from, as this officer's peer wrote it. */
  memberParty(networkHash: string, user: string): string | null {
    if (!/^[0-9a-f]{32}$/.test(user)) return null;
    try {
      const x: unknown = JSON.parse(
        readFileSync(join(this.dir, 'members', networkHash, `${user}.json`), 'utf8'),
      );
      const party = (x as { party?: unknown }).party;
      return typeof party === 'string' ? party : null;
    } catch {
      return null;
    }
  }

  /** Whether this peer admitted `user` to any of its networks. */
  admitted(user: string): boolean {
    if (!/^[0-9a-f]{32}$/.test(user)) return false;
    try {
      return readdirSync(join(this.dir, 'members')).some(
        (net) => this.memberParty(net, user) !== null,
      );
    } catch {
      return false;
    }
  }

  /** The officer parties a voter was admitted to a network through, first join first. */
  joinedThrough(networkHash: string): string[] {
    try {
      const x: unknown = JSON.parse(
        readFileSync(join(this.dir, 'joined', `${networkHash}.json`), 'utf8'),
      );
      const parties = (x as { parties?: unknown }).parties;
      return Array.isArray(parties)
        ? parties.filter((p): p is string => typeof p === 'string')
        : [];
    } catch {
      return [];
    }
  }

  /**
   * Every party this peer replicates with (plan 2.2, law C6): the members it admitted, on an
   * officer's peer, and the parties it was admitted through, on a member's.
   */
  parties(): string[] {
    const out = new Set<string>();
    const list = (path: string): string[] => {
      try {
        return readdirSync(path);
      } catch {
        return [];
      }
    };
    for (const net of list(join(this.dir, 'members')))
      for (const f of list(join(this.dir, 'members', net))) {
        const party = this.memberParty(net, f.replace(/\.json$/, ''));
        if (party) out.add(party);
      }
    for (const f of list(join(this.dir, 'joined')))
      for (const party of this.joinedThrough(f.replace(/\.json$/, ''))) out.add(party);
    return [...out].sort();
  }

  /** Whether this peer admitted members of its own: an officer's peer, the hub the others reach. */
  hosts(): boolean {
    try {
      return readdirSync(join(this.dir, 'members')).some(
        (net) => readdirSync(join(this.dir, 'members', net)).length > 0,
      );
    } catch {
      return false;
    }
  }

  /** A new pass for a network, held by this peer: a voter's by default, or one of `uses` uses. */
  mint(
    networkHash: string,
    uses: number = VOTER_INVITE_USES,
    lifetimeMs: number = VOTER_INVITE_LIFETIME_MS,
  ): {
    readonly key: string;
    readonly secret: string;
    readonly expiresAt: number;
    readonly uses: number;
  } {
    const secret = generateSigningKey();
    const passKey = bytesToHex(signingPublicKey(secret));
    const pass: Pass = {
      networkHash,
      key: passKey,
      expiresAt: this.now() + lifetimeMs,
      uses,
    };
    this.write(join(this.dir, 'invites', `${passKey}.json`), pass);
    const out = {
      key: passKey,
      secret: bytesToHex(secret),
      expiresAt: pass.expiresAt,
      uses: pass.uses,
    };
    secret.fill(0);
    return out;
  }

  private pass(passKey: string): Pass | null {
    if (!/^[0-9a-f]{64}$/.test(passKey)) return null;
    try {
      return JSON.parse(readFileSync(join(this.dir, 'invites', `${passKey}.json`), 'utf8')) as Pass;
    } catch {
      return null;
    }
  }

  private members(networkHash: string): string[] {
    try {
      return readdirSync(join(this.dir, 'members', networkHash));
    } catch {
      return [];
    }
  }

  /** Takes a join message, if `r` is one; a record of a network is not taken. */
  async take(r: Rec): Promise<boolean> {
    if (r.concept === JOIN_REQUEST) {
      await this.admit(r);
      return true;
    }
    if (r.concept === JOIN_ANSWER) {
      this.waiting.get(String(bodyOf(r).networkHash))?.done(bodyOf(r));
      return true;
    }
    const w = this.joiningFor(r);
    if (w) {
      w.records.push(r);
      return true;
    }
    return false;
  }

  private joiningFor(r: Rec): Waiting | undefined {
    // While a join waits, every arrival is part of what the officer's peer sends for it.
    return this.waiting.size === 1 ? [...this.waiting.values()][0] : undefined;
  }

  /** The officer's side: admits a request whose pass this peer holds, and sends the network. */
  private async admit(r: Rec): Promise<void> {
    const b = bodyOf(r);
    const networkHash = String(b.networkHash);
    const to = String(b.party);
    const answer = async (x: Body): Promise<void> => {
      await this.courier?.send(
        to,
        record({
          concept: JOIN_ANSWER,
          author: 'cadre',
          stamp: this.now(),
          entity: `join/${networkHash}`,
          body: { networkHash, ...x },
        }),
      );
    };
    const passKey = r.author.startsWith('join-pass/') ? r.author.slice('join-pass/'.length) : '';
    const pass = this.pass(passKey);
    const dir = new Directory();
    if (pass) dir.add(r.author, passKey, 'person');
    if (!pass || pass.networkHash !== networkHash || signatureRefusal(dir, r) !== null)
      return answer({ refused: 'invitation-invalid' });
    if (pass.expiresAt <= this.now()) return answer({ refused: 'invitation-expired' });
    const user = String(b.user);
    if (!/^[0-9a-f]{32}$/.test(user)) return answer({ refused: 'invitation-invalid' });
    const held = this.members(networkHash);
    let via: 'redeemed' | 'already-member' = 'already-member';
    if (!held.includes(`${user}.json`)) {
      if (held.length >= pass.uses) return answer({ refused: 'invitation-used' });
      this.write(join(this.dir, 'members', networkHash, `${user}.json`), {
        user,
        pass: passKey,
        party: to,
        at: this.now(),
      });
      via = 'redeemed';
    }
    const shared = this.shared();
    const records = (await this.storage.log()).filter((x) => shared.admits(x));
    for (const x of records) await this.courier?.send(to, x);
    await answer({ admitted: via, count: records.length });
  }

  /**
   * The voter's side: asks the code's members to admit `user`, waits for the network, checks its
   * founding records against the code's digest and stores what holds.
   */
  async join(code: JoinCode, user: string, admissionMs: number): Promise<Joined> {
    const courier = this.courier;
    if (!courier) return { ok: false, reason: 'not-reachable' };
    if (this.waiting.size > 0) return { ok: false, reason: 'busy' };
    const records: Rec[] = [];
    let done: (answer: Body) => void = () => {};
    const answered = new Promise<Body>((r) => (done = r));
    this.waiting.set(code.networkHash, { records, done });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const signer = new Signer(
        passHolder(code.invitation.key),
        'person',
        hexToBytes(code.invitation.secret),
      );
      const request = signer.sign(
        record({
          concept: JOIN_REQUEST,
          author: signer.name,
          stamp: this.now(),
          entity: `join/${code.networkHash}/${user}`,
          body: { networkHash: code.networkHash, party: courier.party, user },
        }),
      );
      let sent = false;
      for (const m of code.members)
        if ((await courier.send(partyOf(m), request)) === 'delivered') sent = true;
      if (!sent) return { ok: false, reason: 'not-reachable' };
      const answer = await Promise.race([
        answered,
        new Promise<Body>(
          (r) => (timer = setTimeout(() => r({ refused: 'admission-timeout' }), admissionMs)),
        ),
      ]);
      if (typeof answer.refused === 'string') return { ok: false, reason: answer.refused };
      const founding = foundingOf(records, code.network);
      if (founding.length === 0 || digestOf(founding) !== code.digest)
        return { ok: false, reason: 'anchor-mismatch' };
      const directory = new Directory();
      const add = (name: string, k: string): void => {
        try {
          directory.add(name, k, 'person');
        } catch {
          // a second key for a name comes with the users verbs
        }
      };
      add(code.founder.user, code.founder.key);
      for (const x of records)
        if (x.concept === key(USER_KEY)) add(String(bodyOf(x).user), String(bodyOf(x).key));
      const door = new Door(this.storage, { concepts: this.shared(), directory });
      for (const x of records) await door.arrive(x);
      const log = PenLog.of(await this.storage.log());
      if (!founding.every((x) => log.get(x.id))) return { ok: false, reason: 'anchor-mismatch' };
      // Where the voter's later requests go: the parties it was admitted through.
      this.write(join(this.dir, 'joined', `${code.networkHash}.json`), {
        parties: code.members.map(partyOf),
      });
      return {
        ok: true,
        outcome: 'joined',
        admittedVia: answer.admitted === 'already-member' ? 'already-member' : 'redeemed',
      };
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      this.waiting.delete(code.networkHash);
    }
  }
}
