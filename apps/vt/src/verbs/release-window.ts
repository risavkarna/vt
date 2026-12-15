/**
 * Officer `release-window` through the daemons (plan 4.3; laws F6, F8).
 *
 * As upstream's verb: a read with no token and no party gate. It waits, up to `--wait-ms`, for the
 * election's `releasingKeys`, then reads the key release. Before enough shares are out it checks
 * that no vote block opens (`pre-release-open`) and, with `--needle-file`, that the needle appears
 * in no block, raw or as hex (`needle-in-ciphertext`). With `--await-released n` it waits up to
 * three minutes for n releases (`release-incomplete`), and refuses as soon as one is rejected.
 *
 * The phase is upstream's: `releasing` until k keyholders have released, then `reconstructable`.
 *
 * @module
 */

import { PenLog, type Rec } from '@cosys/meta';

import { KEY_RELEASE, VOTE_BLOCK, key } from '../concepts';
import type { Answer } from '../ctl/protocol';
import type { Peer, Registry } from '../daemon/peer';
import { electionIn } from '../election/election';
import { identifierOf, releasedSecret } from '../election/keys';
import { readPrivate } from '../secret-files';
import { currentElection } from './elections';
import { openNetwork, pickArgs } from './officer';
import { verbRefusal } from './refusals';

export const RELEASE_WINDOW_WAIT_MAX_MS = 1_800_000;
export const RELEASE_WINDOW_AWAIT_MAX = 16;
export const RELEASE_WINDOW_POLL_MS = 1_000;
export const RELEASE_WINDOW_AWAIT_BOUND_MS = 180_000;
const NEEDLE_FILE_MAX_BYTES = 4096;
const ALLOWED = ['network', 'election', 'waitMs', 'awaitReleased', 'needleFile'];

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const bodyOf = (r: Rec): Record<string, unknown> => r.body as Record<string, unknown>;

/** The release as upstream's `getKeyReleaseStatus` gives it: its phase, released and rejected. */
function status(
  log: PenLog,
  election: string,
): { phase: string; releasedCount: number; rejected: number } {
  const e = electionIn(log, election);
  const releases = log
    .records()
    .filter((r) => r.concept === key(KEY_RELEASE) && bodyOf(r).election === election);
  const good = releases.filter(
    (r) =>
      (bodyOf(r).share as { identifier?: unknown } | undefined)?.identifier ===
      identifierOf(r.author),
  );
  const by = new Set(good.map((r) => r.author));
  const k = e?.keyholderNeed ?? Number.POSITIVE_INFINITY;
  return {
    phase: by.size >= k ? 'reconstructable' : 'releasing',
    releasedCount: by.size,
    rejected: releases.length - good.length,
  };
}

/** The needle file's text, as upstream reads it: absolute, private, at most 4 KiB, not empty. */
function needleOf(path: unknown): string {
  if (typeof path !== 'string' || !path.startsWith('/')) throw verbRefusal('needle-file-invalid');
  let text: ReturnType<typeof readPrivate>;
  try {
    text = readPrivate(path, NEEDLE_FILE_MAX_BYTES);
  } catch {
    throw verbRefusal('needle-file-invalid');
  }
  if (typeof text !== 'string' || text.length === 0) throw verbRefusal('needle-file-invalid');
  return text;
}

async function releaseWindow(peer: Peer, args: Answer): Promise<Answer> {
  const began = Date.now();
  const a = Object.fromEntries(Object.entries(args).filter(([k]) => k !== 'peer'));
  pickArgs(a, ALLOWED);
  if (a.network === undefined) throw verbRefusal('network-required');
  if (a.election === undefined || a.election === '') throw verbRefusal('election-required');
  const election = String(a.election);
  const waitText = a.waitMs === undefined ? '0' : String(a.waitMs);
  if (!/^\d{1,7}$/.test(waitText) || Number(waitText) > RELEASE_WINDOW_WAIT_MAX_MS)
    throw verbRefusal('wait-invalid');
  const awaitText = a.awaitReleased === undefined ? '0' : String(a.awaitReleased);
  if (!/^\d{1,2}$/.test(awaitText) || Number(awaitText) > RELEASE_WINDOW_AWAIT_MAX)
    throw verbRefusal('await-invalid');
  const waitMs = Number(waitText);
  const awaitReleased = Number(awaitText);
  const needle = a.needleFile === undefined ? undefined : needleOf(a.needleFile);

  const { net, log } = await openNetwork(peer, a.network);
  const proposal = currentElection(log, String(bodyOf(net).authority), election, Date.now());
  const releaseAt = (proposal.body.timeline as { releasingKeys?: unknown }).releasingKeys;
  if (typeof releaseAt !== 'number') throw verbRefusal('no-release-time');
  const started = Date.now();
  if (releaseAt - started > waitMs) throw verbRefusal('window-not-open');
  while (Date.now() < releaseAt)
    await sleep(Math.min(RELEASE_WINDOW_POLL_MS, releaseAt - Date.now()));
  const waitedMs = Math.max(0, Date.now() - started);

  // Releases and blocks reach this peer from the keyholders and pools, so the whole store is read.
  const read = async (): Promise<PenLog> => PenLog.of(await peer.storage.log());
  let all = await read();
  let s = status(all, election);
  let statusReads = 1;
  let preRelease: Answer | null = null;
  if (s.phase !== 'reconstructable') {
    const blocks = all
      .records()
      .filter((r) => r.concept === key(VOTE_BLOCK) && bodyOf(r).election === election);
    const e = electionIn(all, election);
    // A block opens only with the election secret, which k released shares give (F8).
    if (blocks.length > 0 && e && releasedSecret(all, e, election) !== null)
      throw verbRefusal('pre-release-open');
    let needlesChecked = 0;
    if (needle !== undefined) {
      const hex = Buffer.from(needle, 'utf8').toString('hex');
      for (const b of blocks) {
        needlesChecked++;
        const text = JSON.stringify(b.body);
        if (text.includes(needle) || text.includes(hex)) throw verbRefusal('needle-in-ciphertext');
      }
    }
    preRelease = {
      checked: true,
      phase: s.phase,
      blocks: blocks.length,
      notReconstructable: blocks.length,
      needlesChecked,
      needleFound: false,
    };
  }

  if (awaitReleased > 0) {
    const deadline = Date.now() + RELEASE_WINDOW_AWAIT_BOUND_MS;
    for (;;) {
      if (s.rejected > 0) throw verbRefusal('release-rejected');
      if (s.releasedCount >= awaitReleased) break;
      if (Date.now() >= deadline) throw verbRefusal('release-incomplete');
      await sleep(Math.min(RELEASE_WINDOW_POLL_MS, deadline - Date.now()));
      all = await read();
      s = status(all, election);
      statusReads++;
    }
  }

  return {
    electionId: election,
    releasingKeysAt: new Date(releaseAt).toISOString(),
    waitedMs,
    phase: s.phase,
    releasedCount: s.releasedCount,
    rejected: s.rejected,
    preRelease,
    statusReads,
    ms: Date.now() - began,
  };
}

export const RELEASE_WINDOW_VERBS: Registry = { 'release-window': releaseWindow };
