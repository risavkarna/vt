/**
 * The officer's witness box on its daemon (deviation X3, plan 4.3): a party-signed TSA double.
 *
 * Upstream opens key release at the timeline's `releasingKeys`, by the releaser's clock. vt's
 * deadlines are witness seals instead (ADR-0003): a TSA the election declares stamps polls closed,
 * and keyholders release only after that stamp. On a daemon the officer's peer holds one such
 * TSA: its own key in the peer's `secrets/`, declared with each election it makes, stamping polls
 * closed once its clock passes the election's casting close. The same poll, and the arrival of a
 * vote, sweeps blocks: every whole block of an open election this TSA has not stamped gets its token, covering blocks whose
 * voter side fetched none (the vote-integrity branch's officer sweeper). An RFC 3161 TSA goes
 * behind the same witness box later (`src/time/tsa.ts`).
 *
 * @module
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { bytesToHex, generateSigningKey, hexToBytes, signingPublicKey } from '@cosys/crypto';
import type { PenLog, Rec } from '@cosys/meta';

import { ELECTION_WITNESS, WITNESS_STAMP, key } from '../concepts';
import type { BlockBody } from '../election/count';
import { wholeness } from '../election/countable';
import { electionIn } from '../election/election';
import {
  stamp,
  stampBlock,
  unstampedBlocks,
  type StampBody,
  type WitnessBody,
} from '../election/witness';
import { userIdOf } from '../governance/found';
import { Signer } from '../signing';
import { validate } from '../validation';
import { directoryOf, held } from '../verbs/officer';
import type { Peer } from './peer';

const FILE = 'witness.key';

/** How often an officer's daemon looks for polls to stamp closed. */
export const WITNESS_POLL_MS = 1000;
/** How soon after a vote arrives it looks for blocks to stamp: votes come in groups. */
export const WITNESS_SOON_MS = 100;

/** This peer's TSA key, made on first use, 0600 in its `secrets/`. */
export function witnessKey(peer: Peer): { readonly name: string; readonly key: string } {
  const path = join(peer.secretsDir, FILE);
  if (!existsSync(path)) {
    mkdirSync(peer.secretsDir, { recursive: true, mode: 0o700 });
    const secret = generateSigningKey();
    writeFileSync(path, `${bytesToHex(secret)}\n`, { mode: 0o600, flag: 'wx' });
    secret.fill(0);
  }
  const k = bytesToHex(signingPublicKey(secretOf(peer)));
  return { name: userIdOf(k), key: k };
}

const secretOf = (peer: Peer): Uint8Array =>
  hexToBytes(readFileSync(join(peer.secretsDir, FILE), 'utf8').trim());

/** The elections this peer's TSA was declared for whose polls closed by `now`, still unstamped. */
function due(log: PenLog, me: string, now: number): string[] {
  const out: string[] = [];
  for (const r of log.records()) {
    if (r.concept !== key(ELECTION_WITNESS)) continue;
    const b = r.body as WitnessBody;
    if (b.tsa !== me) continue;
    const e = electionIn(log, b.election);
    if (!e || now < e.castingCloses) continue;
    const stamped = log
      .ofConcept(key(WITNESS_STAMP))
      .some(
        (s) =>
          s.author === me &&
          (s.body as StampBody).event === 'polls_closed' &&
          s.entity === `${b.election}/polls_closed`,
      );
    if (!stamped && !out.includes(b.election)) out.push(b.election);
  }
  return out;
}

/**
 * The blocks of an election this TSA has still to stamp and may: those whose every voter has
 * consented. A stamp then says when a block became whole, so a voter who holds a consent back, and
 * gives it once the others have pooled again, gets a later time than the block that replaced it
 * (ADR-0005, amendment of 2026-12-28).
 */
function wholeUnstamped(log: PenLog, election: string, tsa: string): string[] {
  const due = unstampedBlocks(log, election, tsa);
  if (due.length === 0) return due;
  const whole = wholeness(log, election);
  return due.filter((id) => {
    const block = log.get(id);
    return block !== undefined && whole(block as Rec<BlockBody>, Infinity);
  });
}

/**
 * Stamps polls closed for every election of this peer's TSA that is due, and sweeps a timestamp
 * token onto every whole block of an open election this TSA has not stamped; returns how many records
 * were written. Each stamp is checked as any arrival is before it is written.
 */
export async function stampDue(peer: Peer, now = Date.now()): Promise<number> {
  if (!existsSync(join(peer.secretsDir, FILE))) return 0;
  const { name } = witnessKey(peer);
  let log = await held(peer);
  const elections = due(log, name, now);
  const blocks = new Set<string>();
  for (const id of elections) {
    const e = electionIn(log, id);
    if (e) for (const b of wholeUnstamped(log, id, name)) blocks.add(b);
  }
  // Blocks of elections whose polls are still open are swept too, not only due ones.
  for (const r of log.records()) {
    if (r.concept !== key(ELECTION_WITNESS)) continue;
    const b = r.body as WitnessBody;
    if (b.tsa !== name || elections.includes(b.election)) continue;
    const e = electionIn(log, b.election);
    if (!e || now < e.castingOpens) continue;
    for (const x of wholeUnstamped(log, b.election, name)) blocks.add(x);
  }
  if (elections.length === 0 && blocks.size === 0) return 0;
  const secret = secretOf(peer);
  try {
    const signer = new Signer(name, 'person', secret);
    const written: Rec[] = [];
    const write = (r: Rec): void => {
      const signed = signer.sign(r);
      if (
        validate(signed, log, { concepts: peer.concepts, directory: directoryOf(log) }) !== 'valid'
      )
        return;
      log = log.append(signed);
      written.push(signed);
    };
    for (const id of elections) write(stamp(name, id, 'polls_closed', now));
    for (const id of blocks) write(stampBlock(name, id, now));
    for (const r of written) await peer.storage.append(r);
    return written.length;
  } finally {
    secret.fill(0);
  }
}
