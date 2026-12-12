/**
 * A keyholder's share of an election key, kept on its device across a daemon restart (plan 4.1).
 *
 * The ceremony runs in the keyholder's daemon, and the share it ends with is needed again only at
 * release, which may come days later. The daemon writes it once, 0600 in the peer's `secrets/`,
 * named by a hash of the election id, the moment it holds it; it never rewrites it (pen only).
 * A daemon that restarts reads it back before a release. As upstream's vault does, the file lives
 * beside the person's other secrets on that one device; wrapping it under the token is open.
 *
 * @module
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { sha256Hex, type KeyShare } from '@cosys/crypto';

import type { ElectionBody } from '../election/election';
import { Keyholder } from '../election/keys';
import type { Peer } from './peer';

interface Kept {
  readonly share: KeyShare;
  readonly attempt: number;
}

const fileOf = (peer: Peer, election: string): string =>
  join(
    peer.secretsDir,
    `dkg-share-${sha256Hex(new TextEncoder().encode(election)).slice(0, 32)}.json`,
  );

/** Keeps the share a keyholder now holds, once: a file already there is left as it is. */
export function keepShare(peer: Peer, election: string, holder: Keyholder): void {
  const kept = holder.kept;
  if (!kept) return;
  const path = fileOf(peer, election);
  if (existsSync(path)) return;
  mkdirSync(peer.secretsDir, { recursive: true, mode: 0o700 });
  writeFileSync(path, `${JSON.stringify({ election, ...kept })}\n`, { mode: 0o600, flag: 'wx' });
}

/** The keyholder this device kept a share for, or `null`. */
export function keptHolder(
  peer: Peer,
  name: string,
  e: ElectionBody,
  election: string,
): Keyholder | null {
  const path = fileOf(peer, election);
  if (!existsSync(path)) return null;
  const k = JSON.parse(readFileSync(path, 'utf8')) as Kept & { election?: unknown };
  if (k.election !== election) return null;
  return Keyholder.restored(name, e, election, { share: k.share, attempt: k.attempt });
}
