/**
 * Officer `tally` and `publish`, and the officer's and keyholder's `results` read, through the
 * daemons (plan track 6; laws F1 to F5, F8, E5).
 *
 * As upstream's verbs (`vote-cli` `officer/tally.ts`, `publish.ts`, `results.ts`, read at
 * a8b3835): the same arguments, refusal order and answer fields. The count is
 * `src/election/results.ts`, read over everything the peer holds, since blocks and releases reach
 * it from the pools and the keyholders.
 *
 * `tally` opens the officer's key once to check it and signs nothing. `publish` signs one
 * RESULT_SEAL on the tally root and the list of blocks that count, upstream's published tally; a
 * second call finds it and answers `already-published` with nothing signed. `results` needs no token: it polls every 5 s, up to
 * `--wait-ms`, until the election is tallied and, with `--require-published`, a seal on the root
 * this peer computes is held.
 *
 * @module
 */

import { bytesToHex, signingPublicKey } from '@cosys/crypto';
import { PenLog, type Rec } from '@cosys/meta';

import { RESULT_SEAL, key } from '../concepts';
import type { Answer } from '../ctl/protocol';
import type { Peer, Registry } from '../daemon/peer';
import {
  countsMultiset,
  openedSetSha256,
  publication,
  resultsOf,
  sealsOf,
  type Opened,
  type Results,
} from '../election/results';
import { sealedLists } from '../election/countable';
import { electionIn } from '../election/election';
import { userIdOf } from '../governance/found';
import { canonicalJson, record, sha256 } from '../records';
import { readPrivate } from '../secret-files';
import { Signer } from '../signing';
import { validate } from '../validation';
import { TokenRefused } from '../vault';
import { approvalFile, currentElection } from './elections';
import { assertTestParty, directoryOf, held, openNetwork, pickArgs } from './officer';
import { tokenRefused, verbRefusal } from './refusals';

export const RESULTS_POLL_MS = 5_000;
/** The least time a voter's results read gives a fetch of the counted records. */
export const RESULTS_FETCH_MIN_MS = 10_000;
export const RESULTS_WAIT_MAX_MS = 600_000;
const ELECTION_ID = /^[A-Za-z0-9._-]{1,128}$/;
const NEEDLE_FILE_MAX_BYTES = 4096;
const EXPECTED_FILE_MAX_BYTES = 65_536;
const EXPECTED_FILES_MAX = 16;
const APPROVAL = ['tokenFile', 'approvalToken'];
const TALLY_ARGS = ['network', 'election', 'expectedFiles', 'needleFile', ...APPROVAL];
const PUBLISH_ARGS = ['network', 'election', ...APPROVAL];
const RESULTS_ARGS = [
  'network',
  'election',
  'waitMs',
  'requirePublished',
  'expectedFiles',
  'needleFile',
];

type Tallied = Extract<Results, { status: 'tallied' }>;

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const argsOf = (args: Answer): Answer =>
  Object.fromEntries(Object.entries(args).filter(([k]) => k !== 'peer'));

/** Upstream's `requireElection`: absent is `election-required`, any other shape `election-unknown`. */
function electionArg(a: Answer): string {
  const v = a.election;
  if (v === undefined || v === '') throw verbRefusal('election-required');
  if (typeof v !== 'string' || !ELECTION_ID.test(v)) throw verbRefusal('election-unknown');
  return v;
}

/** One private file's text, or the refusal `code`. */
function privateText(path: unknown, max: number, code: string): string {
  if (typeof path !== 'string' || !path.startsWith('/')) throw verbRefusal(code);
  let text: ReturnType<typeof readPrivate>;
  try {
    text = readPrivate(path, max);
  } catch {
    throw verbRefusal(code);
  }
  if (typeof text !== 'string') throw verbRefusal(code);
  return text;
}

/** The needle file's trimmed text (`needle-file-invalid`). */
function needleOf(path: unknown): string {
  const text = privateText(path, NEEDLE_FILE_MAX_BYTES, 'needle-file-invalid').trim();
  if (text.length === 0) throw verbRefusal('needle-file-invalid');
  return text;
}

/** The voters' choice files, a comma list of up to 16, each a JSON array of opened entries. */
function expectedOf(v: unknown): Opened[] {
  if (typeof v !== 'string' || v.length === 0) throw verbRefusal('expected-file-invalid');
  const paths = v.split(',').map((p) => p.trim());
  if (paths.length > EXPECTED_FILES_MAX) throw verbRefusal('expected-file-invalid');
  const out: Opened[] = [];
  for (const p of paths) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(privateText(p, EXPECTED_FILE_MAX_BYTES, 'expected-file-invalid'));
    } catch {
      throw verbRefusal('expected-file-invalid');
    }
    if (!Array.isArray(parsed)) throw verbRefusal('expected-file-invalid');
    for (const e of parsed as unknown[]) {
      const x = e as { ballotId?: unknown; answers?: unknown };
      if (typeof x.ballotId !== 'string' || !Array.isArray(x.answers))
        throw verbRefusal('expected-file-invalid');
      const answers = (x.answers as unknown[]).map((a) => {
        const y = a as { questionCode?: unknown; optionCodes?: unknown };
        if (
          typeof y.questionCode !== 'string' ||
          !Array.isArray(y.optionCodes) ||
          !y.optionCodes.every((c) => typeof c === 'string')
        )
          throw verbRefusal('expected-file-invalid');
        return {
          questionCode: y.questionCode,
          optionCodes: [...(y.optionCodes as string[])].sort(),
        };
      });
      out.push({
        ballotId: x.ballotId,
        answers: answers.sort((a, b) => (a.questionCode < b.questionCode ? -1 : 1)),
      });
    }
  }
  return out;
}

/** The engine's status as upstream's refusal names it. */
function requireTallied(r: Results): Tallied {
  if (r.status !== 'tallied') throw verbRefusal(`results-${r.status}`);
  return r;
}

/** Upstream's opened-set check: the opened votes agree with the counts, the files and the needle. */
function openedCheck(
  r: Tallied,
  expected: Opened[] | undefined,
  needle: string | undefined,
): {
  openedCount: number;
  openedSetSha256: string;
  expectedMatch: boolean | null;
  needleInOpened: boolean | null;
} {
  if (r.opened.length !== r.totals.valid) throw verbRefusal('opened-set-mismatch');
  const hash = openedSetSha256(r.opened);
  let expectedMatch: boolean | null = null;
  if (expected !== undefined) {
    expectedMatch = openedSetSha256(expected) === hash;
    if (!expectedMatch) throw verbRefusal('opened-set-mismatch');
  }
  let needleInOpened: boolean | null = null;
  if (needle !== undefined) {
    needleInOpened = r.opened.some((e) => e.answers.some((a) => a.optionCodes.includes(needle)));
    if (!needleInOpened) throw verbRefusal('needle-not-opened');
  }
  return { openedCount: r.opened.length, openedSetSha256: hash, expectedMatch, needleInOpened };
}

/** Everything this peer holds: blocks, consents, releases and seals come from other peers. */
const everything = async (peer: Peer): Promise<PenLog> => await held(peer);

/** Opens the officer's key from the token file, checks it is this officer's, and hands it to `use`. */
async function withOfficerKey<T>(
  peer: Peer,
  tokenFile: string,
  act: (me: string, secret: Uint8Array) => Promise<T>,
): Promise<T> {
  const pub = peer.vault.publicKey();
  if (pub === null) throw verbRefusal('identity-absent');
  peer.authPrompts++;
  let secret: Uint8Array;
  try {
    ({ secret } = peer.vault.key(tokenFile));
  } catch (e) {
    if (e instanceof TokenRefused) throw tokenRefused(e.operation);
    throw e;
  }
  try {
    const me = userIdOf(pub);
    if (userIdOf(bytesToHex(signingPublicKey(secret))) !== me) throw tokenRefused('hold');
    return await act(me, secret);
  } finally {
    secret.fill(0);
  }
}

async function tally(peer: Peer, args: Answer): Promise<Answer> {
  const began = Date.now();
  const a = argsOf(args);
  pickArgs(a, TALLY_ARGS);
  assertTestParty(peer);
  if (a.network === undefined) throw verbRefusal('network-required');
  const electionId = electionArg(a);
  const expected = a.expectedFiles === undefined ? undefined : expectedOf(a.expectedFiles);
  const needle = a.needleFile === undefined ? undefined : needleOf(a.needleFile);
  const tokenFile = approvalFile(a);
  const { net, log } = await openNetwork(peer, a.network);
  currentElection(log, String((net.body as Answer).authority), electionId, Date.now());
  return withOfficerKey(peer, tokenFile, async () => {
    const t = Date.now();
    const r = requireTallied(resultsOf(await everything(peer), electionId));
    const tallyMs = Date.now() - t;
    const d = Date.now();
    const opened = openedCheck(r, expected, needle);
    return {
      electionId,
      revision: r.revision,
      status: r.status,
      blockCount: r.blockCount,
      valid: r.totals.valid,
      invalid: r.totals.invalid,
      excluded: r.totals.excluded,
      counts: countsMultiset(r),
      tallyRoot8: r.tallyRoot.slice(0, 8),
      blockRoot8: r.blockRoot.slice(0, 8),
      openedCount: opened.openedCount,
      expectedMatch: opened.expectedMatch,
      needleInOpened: opened.needleInOpened,
      // The key is opened to check it and signs nothing.
      signatures: 0,
      tallyMs,
      decryptMs: Date.now() - d,
      ms: Date.now() - began,
    };
  });
}

async function publish(peer: Peer, args: Answer): Promise<Answer> {
  const began = Date.now();
  const a = argsOf(args);
  pickArgs(a, PUBLISH_ARGS);
  assertTestParty(peer);
  if (a.network === undefined) throw verbRefusal('network-required');
  const electionId = electionArg(a);
  const tokenFile = approvalFile(a);
  const { net, log } = await openNetwork(peer, a.network);
  currentElection(log, String((net.body as Answer).authority), electionId, Date.now());
  return withOfficerKey(peer, tokenFile, async (me, secret) => {
    let all = await everything(peer);
    const r = requireTallied(resultsOf(all, electionId));
    const t = Date.now();
    // Sealed already, or signed by this officer: nothing more to sign. Another officer's seal alone
    // is no reason to stop, since the election may need more than one.
    const e = electionIn(all, electionId);
    const lists = e ? sealedLists(all, e, electionId) : [];
    const had = sealsOf(all, electionId).find(
      (s) =>
        (s.body as Answer).root === r.tallyRoot &&
        (s.author === me || lists.some((l) => l.root === r.tallyRoot)),
    );
    // A list is sealed and this peer counts another: it lacks a sealed block, or two lists are
    // sealed. A second list would only make a conflict.
    if (!had && lists.length > 0) throw verbRefusal('publish-invalid-tally');
    let seal: Rec;
    if (had) seal = had;
    else {
      const unsigned = record({
        concept: key(RESULT_SEAL),
        author: me,
        stamp: Date.now(),
        entity: `${electionId}/result`,
        refs: [{ role: 'seals', target: electionId }],
        body: {
          election: electionId,
          root: r.tallyRoot,
          blocks: r.blocks,
          removals: r.removals,
        },
      });
      // Upstream's signer opens the key a second time for the one signature.
      peer.authPrompts++;
      seal = new Signer(me, 'person', secret).sign(unsigned);
      const verdict = validate(seal, all, {
        concepts: peer.concepts,
        directory: directoryOf(await held(peer)),
      });
      if (verdict !== 'valid') throw verbRefusal('publish-invalid-tally');
      await peer.storage.append(seal);
      await peer.replicate?.();
      all = await everything(peer);
    }
    return {
      electionId,
      revision: r.revision,
      outcome: had ? 'already-published' : 'published',
      publishedAt: new Date(seal.stamp).toISOString(),
      tallyRoot8: r.tallyRoot.slice(0, 8),
      rows: sealsOf(all, electionId).length,
      signatures: had ? 0 : 1,
      publishMs: Date.now() - t,
      ms: Date.now() - began,
    };
  });
}

/**
 * The agreement every peer computes: the same fields hash the same on every peer that agrees. What
 * was left out is not in it: a peer that received a late block and one that did not agree on the
 * result (ADR-0004, amendment of 2026-12-28).
 */
function agreementSha256(r: Tallied, opened: string, pub: ReturnType<typeof publication>): string {
  const counts = [...r.counts.entries()].sort(([x], [y]) => (x < y ? -1 : 1));
  return sha256(
    canonicalJson({
      electionId: r.electionId,
      revision: r.revision,
      status: r.status,
      tallyRoot: r.tallyRoot,
      blockRoot: r.blockRoot,
      blockCount: r.blockCount,
      totals: { valid: r.totals.valid, invalid: r.totals.invalid },
      ballots: r.ballots.filter((b) => b.valid + b.invalid > 0).map(({ excluded: _, ...b }) => b),
      countsSha256: sha256(canonicalJson(counts)),
      openedSetSha256: opened,
      publication: pub,
    }),
  );
}

/**
 * The results read. `before` runs ahead of each poll, given the election and the time left: a
 * voter fetches the counted records it does not receive there (interest sets, voter blocks).
 */
async function results(
  peer: Peer,
  args: Answer,
  before?: (electionId: string, network: string, leftMs: number) => Promise<void>,
): Promise<Answer> {
  const began = Date.now();
  const a = argsOf(args);
  pickArgs(a, RESULTS_ARGS);
  if (a.network === undefined) throw verbRefusal('network-required');
  const electionId = electionArg(a);
  let waitMs = 0;
  if (a.waitMs !== undefined) {
    if (
      typeof a.waitMs !== 'string' ||
      !/^\d{1,7}$/.test(a.waitMs) ||
      Number(a.waitMs) > RESULTS_WAIT_MAX_MS
    )
      throw verbRefusal('wait-invalid');
    waitMs = Number(a.waitMs);
  }
  if (
    a.requirePublished !== undefined &&
    a.requirePublished !== true &&
    a.requirePublished !== 'true'
  )
    throw verbRefusal('bad-arg');
  const requirePublished = a.requirePublished !== undefined;
  const expected = a.expectedFiles === undefined ? undefined : expectedOf(a.expectedFiles);
  const needle = a.needleFile === undefined ? undefined : needleOf(a.needleFile);
  await openNetwork(peer, a.network);
  const started = Date.now();
  let polls = 0;
  let r: Results;
  let all: PenLog;
  for (;;) {
    polls++;
    await before?.(
      electionId,
      String(a.network),
      Math.max(RESULTS_FETCH_MIN_MS, waitMs - (Date.now() - started)),
    );
    all = await everything(peer);
    r = resultsOf(all, electionId);
    const p = r.status === 'tallied' ? publication(all, r) : null;
    const verified = p !== null && p.found && p.signatureValid && p.treeOk && p.matchesRecomputed;
    if (r.status === 'tallied' && (!requirePublished || verified)) break;
    const waited = Date.now() - started;
    if (waited >= waitMs) {
      if (r.status !== 'tallied') throw verbRefusal(`results-${r.status}`);
      throw verbRefusal('publication-unverified');
    }
    await sleep(Math.min(RESULTS_POLL_MS, waitMs - waited));
  }
  const tallied = r as Tallied;
  const opened = openedCheck(tallied, expected, needle);
  const pub = publication(all, tallied);
  return {
    electionId,
    revision: tallied.revision,
    status: tallied.status,
    blockCount: tallied.blockCount,
    valid: tallied.totals.valid,
    invalid: tallied.totals.invalid,
    excluded: tallied.totals.excluded,
    counts: countsMultiset(tallied),
    tallyRoot8: tallied.tallyRoot.slice(0, 8),
    blockRoot8: tallied.blockRoot.slice(0, 8),
    publication: pub,
    openedCount: opened.openedCount,
    expectedMatch: opened.expectedMatch,
    needleInOpened: opened.needleInOpened,
    agreementSha256: agreementSha256(tallied, opened.openedSetSha256, pub),
    polls,
    waitedMs: Date.now() - started,
    ms: Date.now() - began,
  };
}

/** The officer's results verbs. */
export const OFFICER_RESULTS_VERBS: Registry = { tally, publish, results };
/** The keyholder's `results`, the same read (upstream's keyholder group calls the officer's). */
export const KEYHOLDER_RESULTS_VERBS: Registry = { results };
/** For the voter's `results` (track 5), the same read. */
export { results as resultsVerb };
