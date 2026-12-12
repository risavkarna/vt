/**
 * Keyholder `release` through the daemons (plan 4.3; laws F6, C6; deviation X3).
 *
 * As upstream's verb: arguments, then this device's seat, then the election's `releasingKeys` from
 * its timeline (`no-release-time`; `window-not-open` when more than `--wait-ms` remains, with no key
 * opened), then the release, then an optional wait for `--await-count` releases. A repeat answers
 * `alreadyReleased` and opens nothing; a release opens the key twice, as upstream's vault does.
 *
 * vt adds one wait (X3): a keyholder releases only once a TSA the election declares has stamped
 * polls closed, so the writer's clock does not open the window. A stamp that does not come within
 * upstream's task wait refuses `no-release-task`, the code upstream gives a release with nothing
 * to release yet.
 *
 * @module
 */

import { bytesToHex, signingPublicKey } from '@cosys/crypto';
import type { PenLog, Rec } from '@cosys/meta';

import { INVITATION_ANSWER, KEY_RELEASE, key } from '../concepts';
import { keptHolder } from '../daemon/shares';
import type { Answer } from '../ctl/protocol';
import type { Peer, Registry } from '../daemon/peer';
import { electionIn } from '../election/election';
import { witnessedAt } from '../election/witness';
import { userIdOf } from '../governance/found';
import { Signer } from '../signing';
import { validate } from '../validation';
import { TokenRefused } from '../vault';
import { keyholderArgs, keyholderRefusal, type Spec } from './authority-join';
import { KEYHOLDERS, proposalOf, seatHolders } from './dkg';
import { openKeyholderNetwork } from './keyholder-seat';
import { directoryOf, held } from './officer';
import { Refusal } from './refusals';

/** Upstream's waits (`release.ts`). */
export const RELEASE_TASK_RETRY_MS = 10_000;
export const RELEASE_TASK_WAIT_MS = 60_000;
export const RELEASE_AWAIT_POLL_MS = 2_000;
export const RELEASE_AWAIT_MAX_MS = 180_000;
/** Key openings a release costs: the preflight and the signature. */
const RELEASE_OPENINGS = 2;

const SPEC: Readonly<Record<string, Spec>> = {
  network: { kind: 'network', required: true },
  election: { kind: 'election', required: true },
  tokenFile: { kind: 'abs-path' },
  waitMs: { kind: 'int', min: 0, max: 900_000 },
  awaitCount: { kind: 'int', min: 0, max: 16 },
};

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** The keyholders whose shares of an election are released, as this peer holds them. */
const releasers = (log: PenLog, election: string): Set<string> =>
  new Set(
    log
      .records()
      .filter(
        (r) =>
          r.concept === key(KEY_RELEASE) &&
          (r.body as { election?: unknown }).election === election,
      )
      .map((r) => r.author),
  );

async function release(peer: Peer, args: Answer): Promise<Answer> {
  const began = Date.now();
  keyholderArgs('release', args, SPEC);
  const before = peer.authPrompts;
  try {
    return await releasing(peer, args, began, before);
  } catch (e) {
    // Upstream's `measureUnwraps`: a refusal says what the call cost in key openings.
    if (e instanceof Refusal && e.name === 'KeyholderVerbError')
      throw new Refusal(e.name, e.code, `${e.text} unwraps=${peer.authPrompts - before}`, e.causes);
    throw e;
  }
}

async function releasing(peer: Peer, args: Answer, began: number, before: number): Promise<Answer> {
  const election = args.election as string;
  const waitMs = typeof args.waitMs === 'number' ? args.waitMs : Number(args.waitMs ?? 0);
  const awaitCount =
    typeof args.awaitCount === 'number' ? args.awaitCount : Number(args.awaitCount ?? 0);
  const tokenFile = typeof args.tokenFile === 'string' ? args.tokenFile : undefined;
  const pub = peer.vault.publicKey();
  const me = pub === null ? null : userIdOf(pub);
  // An empty store refuses before the network is opened: no seat of any election is this device's.
  const accepted = (await held(peer))
    .records()
    .some(
      (r) =>
        r.concept === key(INVITATION_ANSWER) &&
        (r.body as { accepted?: unknown }).accepted === true &&
        (r.body as { user?: unknown }).user === me,
    );
  if (me === null || !accepted) throw keyholderRefusal('release', 'identity-not-found');
  await openKeyholderNetwork(peer, 'release', args.network as string);
  let log = await held(peer);
  if (![...seatHolders(log, election).values()].includes(me))
    throw keyholderRefusal('release', 'identity-not-found');
  const releaseAt = proposalOf(log, election)?.timeline.releasingKeys;
  if (typeof releaseAt !== 'number') throw keyholderRefusal('release', 'no-release-time');
  const remaining = releaseAt - Date.now();
  if (remaining > 0) {
    if (remaining > waitMs) throw keyholderRefusal('release', 'window-not-open');
    await sleep(remaining);
  }
  // X3: polls closed are witnessed by a declared TSA before any share leaves.
  const deadline = Date.now() + RELEASE_TASK_WAIT_MS;
  for (;;) {
    log = await held(peer);
    const e = electionIn(log, election);
    if (e && witnessedAt(log, e, election, 'polls_closed') !== null) break;
    if (Date.now() + RELEASE_TASK_RETRY_MS > deadline)
      throw keyholderRefusal('release', 'no-release-task');
    await sleep(RELEASE_TASK_RETRY_MS);
  }
  const alreadyReleased = releasers(log, election).has(me);
  if (!alreadyReleased) await publish(peer, log, election, me, tokenFile);
  let releasedCount = releasers(await held(peer), election).size;
  const awaitDeadline = Date.now() + RELEASE_AWAIT_MAX_MS;
  while (awaitCount > 0 && releasedCount < awaitCount) {
    if (Date.now() + RELEASE_AWAIT_POLL_MS > awaitDeadline) break;
    await sleep(RELEASE_AWAIT_POLL_MS);
    releasedCount = releasers(await held(peer), election).size;
  }
  return {
    released: true,
    alreadyReleased,
    releaseUnwraps: peer.authPrompts - before,
    releasedCount,
    rejected: 0,
    ms: Date.now() - began,
  };
}

/** Signs and writes this keyholder's release, checked as any arrival is, and hands it on (C6). */
async function publish(
  peer: Peer,
  log: PenLog,
  election: string,
  me: string,
  tokenFile: string | undefined,
): Promise<void> {
  const e = electionIn(log, election);
  // The share is in the daemon that ran the ceremony, or kept on this device across a restart.
  const holder =
    KEYHOLDERS.get(peer)?.get(election) ?? (e ? keptHolder(peer, me, e, election) : null);
  if (!e || !holder?.hasShare) throw keyholderRefusal('release', 'identity-not-found');
  if (tokenFile === undefined) throw keyholderRefusal('release', 'auth-denied');
  peer.authPrompts += RELEASE_OPENINGS;
  let secret: Uint8Array;
  try {
    ({ secret } = peer.vault.key(tokenFile));
  } catch (err) {
    if (err instanceof TokenRefused) throw keyholderRefusal('release', 'auth-denied');
    throw err;
  }
  try {
    if (userIdOf(bytesToHex(signingPublicKey(secret))) !== me)
      throw keyholderRefusal('release', 'auth-denied');
    const r: Rec = new Signer(me, 'person', secret).sign(holder.release(log, Date.now()));
    if (validate(r, log, { concepts: peer.concepts, directory: directoryOf(log) }) !== 'valid')
      throw keyholderRefusal('release', 'unknown');
    await peer.storage.append(r);
  } finally {
    secret.fill(0);
  }
  await peer.replicate?.();
}

export const RELEASE_VERBS: Registry = { release };
