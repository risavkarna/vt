/**
 * `vt <role> start --state <dir> --relay <relay.env> --party <id>`: what a daemon is started with.
 *
 * The layout is upstream's: the state directory is `<run>/<party>/<label>`, its basename is the
 * peer's label and its parent's basename is the party. A state directory inside this repository is
 * refused, and so is a test posture on a reserved party. Each refusal is a code alone; nothing from
 * the command line is echoed.
 *
 * Not carried yet (refused as `not-yet`, listed in `docs/baseline.md`): colocating roles in one
 * process, instruments, the peer budget, ping settings, and the boot and run time limits.
 *
 * @module
 */

import { existsSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Role } from '../ctl/protocol';

export const LABEL = /^[a-z][a-z0-9-]{0,31}$/;
export const PARTY = /^[a-z0-9][a-z0-9-]{2,62}$/;
/** The production party and the relay's own: no test posture on either, and no peer on the relay's. */
export const PRODUCTION_PARTY = 'votetorrent';
export const RELAY_PARTY = 'votetorrent-relay';

export interface StartOptions {
  readonly role: Role;
  readonly label: string;
  readonly party: string;
  readonly peerDir: string;
  readonly relayEnv: string;
  readonly posture: 'production' | 'test';
  readonly acceptTokenAttestations: boolean;
  readonly relayReadyMs: number;
}

export class StartRefused extends Error {
  override readonly name = 'StartRefused';
  constructor(readonly code: string) {
    super(code);
  }
}

const KNOWN = new Set(['state', 'relay', 'party', 'acceptTokenAttestations', 'relayReadyMs']);
const NOT_YET = new Set([
  'colocate',
  'instruments',
  'maxPeers',
  'pingIntervalMs',
  'pingTimeoutMs',
  'bootTimeoutMs',
  'maxRuntimeMs',
]);

/** This repository's root: a peer's state never lives inside it. */
export const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));

/** Whether `path`, or where it would be made, is inside `root` (symbolic links resolved). */
export function inside(path: string, root: string): boolean {
  let p = path;
  while (!existsSync(p) && dirname(p) !== p) p = dirname(p);
  const real = (x: string): string => {
    try {
      return realpathSync(x);
    } catch {
      return resolve(x);
    }
  };
  const r = real(root);
  const q = real(p);
  return q === r || q.startsWith(r.endsWith(sep) ? r : r + sep);
}

export function readStartArgs(
  role: Role,
  args: Record<string, unknown>,
  repoRoot = REPO_ROOT,
): StartOptions {
  for (const key of Object.keys(args)) {
    if (NOT_YET.has(key)) throw new StartRefused('not-yet');
    if (!KNOWN.has(key)) throw new StartRefused('unknown-flag');
  }
  const state = args['state'];
  if (typeof state !== 'string' || state === '') throw new StartRefused('state-missing');
  if (!isAbsolute(state)) throw new StartRefused('state-relative');
  const peerDir = resolve(state);
  if (inside(peerDir, repoRoot)) throw new StartRefused('state-in-repo');
  const label = basename(peerDir);
  if (!LABEL.test(label)) throw new StartRefused('label-shape');
  const party = args['party'];
  if (typeof party !== 'string' || party === '') throw new StartRefused('party-missing');
  if (!PARTY.test(party)) throw new StartRefused('party-shape');
  if (basename(dirname(peerDir)) !== party) throw new StartRefused('layout-party');
  const relay = args['relay'];
  if (typeof relay !== 'string' || !isAbsolute(relay)) throw new StartRefused('relay-missing');
  const token = args['acceptTokenAttestations'];
  if (token !== undefined) {
    if (token !== true) throw new StartRefused('posture-shape');
    if (role !== 'officer') throw new StartRefused('posture-role');
    if (party === PRODUCTION_PARTY || party === RELAY_PARTY)
      throw new StartRefused('production-party');
  } else if (party === RELAY_PARTY) throw new StartRefused('party-reserved');
  let relayReadyMs = 90_000;
  if (args['relayReadyMs'] !== undefined) {
    const text = String(args['relayReadyMs']);
    relayReadyMs = /^\d{1,12}$/.test(text) ? Number(text) : 0;
    if (relayReadyMs < 1000 || relayReadyMs > 90_000) throw new StartRefused('relay-ready-ms');
  }
  return {
    role,
    label,
    party,
    peerDir,
    relayEnv: resolve(relay),
    posture: token === true ? 'test' : 'production',
    acceptTokenAttestations: token === true,
    relayReadyMs,
  };
}
