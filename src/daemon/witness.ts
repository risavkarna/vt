/**
 * The officer's witness box on its daemon (deviation X3, plan 4.3): a party-signed TSA double.
 *
 * Upstream opens key release at the timeline's `releasingKeys`, by the releaser's clock. vt's
 * deadlines are witness seals instead (ADR-0003): a TSA the election declares stamps polls closed,
 * and keyholders release only after that stamp. On a daemon the officer's peer holds one such
 * TSA: its own key in the peer's `secrets/`, declared with each election it makes, stamping polls
 * closed once its clock passes the election's casting close. An RFC 3161 TSA goes behind the same
 * witness box later (`src/time/tsa.ts`).
 *
 * @module
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { bytesToHex, generateSigningKey, hexToBytes, signingPublicKey } from '@cosys/crypto';
import type { PenLog, Rec } from '@cosys/meta';

import { ELECTION_WITNESS, WITNESS_STAMP, key } from '../concepts';
import { electionIn } from '../election/election';
import { stamp, type StampBody, type WitnessBody } from '../election/witness';
import { userIdOf } from '../governance/found';
import { Signer } from '../signing';
import { validate } from '../validation';
import { directoryOf, held } from '../verbs/officer';
import type { Peer } from './peer';

const FILE = 'witness.key';

/** How often an officer's daemon looks for polls to stamp closed. */
export const WITNESS_POLL_MS = 1000;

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
      .records()
      .some(
        (s) =>
          s.concept === key(WITNESS_STAMP) &&
          s.author === me &&
          (s.body as StampBody).event === 'polls_closed' &&
          s.entity === `${b.election}/polls_closed`,
      );
    if (!stamped && !out.includes(b.election)) out.push(b.election);
  }
  return out;
}

/**
 * Stamps polls closed for every election of this peer's TSA that is due; returns how many. Each
 * stamp is checked as any arrival is before it is written.
 */
export async function stampDue(peer: Peer, now = Date.now()): Promise<number> {
  if (!existsSync(join(peer.secretsDir, FILE))) return 0;
  const { name } = witnessKey(peer);
  let log = await held(peer);
  const elections = due(log, name, now);
  if (elections.length === 0) return 0;
  const secret = secretOf(peer);
  try {
    const signer = new Signer(name, 'person', secret);
    const written: Rec[] = [];
    for (const id of elections) {
      const r = signer.sign(stamp(name, id, 'polls_closed', now));
      if (validate(r, log, { concepts: peer.concepts, directory: directoryOf(log) }) !== 'valid')
        continue;
      log = log.append(r);
      written.push(r);
    }
    for (const r of written) await peer.storage.append(r);
    return written.length;
  } finally {
    secret.fill(0);
  }
}
