/**
 * The officer's certification verbs (plan track 6): `certifications` and `certify-election`, with
 * upstream's arguments, refusal order and answer fields (`vote-cli` `election-config-verbs.ts`
 * `runCertifications` and `runCertifyElection`, and `workflows` `certification.ts`, read at a8b3835).
 *
 * A certification names the published tally's root (`src/election/certify.ts`, law E5): the root of
 * the RESULT_SEAL `publish` wrote, when it is the root this peer counts. `certify-election` checks
 * its arguments, the token's arguments and the election, opens the officer's key (upstream's signer
 * preflight), then the statement's length and whether `certificationStarts` has come. Then, as
 * upstream's engine: `no-tally` before a published tally, `already-certified` once a certification
 * took effect, `certification-pending` while one waits for co-signers, else it proposes and signs.
 * The proposer's signature counts, so with one officer needed the certification takes effect at once.
 *
 * @module
 */

import { bytesToHex, signingPublicKey } from '@cosys/crypto';
import { PenLog, type Rec } from '@cosys/meta';

import type { Answer } from '../ctl/protocol';
import type { Peer, Registry } from '../daemon/peer';
import {
  STATEMENT_MAX,
  certification,
  proposeCertification,
  type Certification,
  type Outcome,
} from '../election/certify';
import { electionIn, type ElectionBody } from '../election/election';
import { resultsOf, sealsOf } from '../election/results';
import { userIdOf } from '../governance/found';
import { Signer } from '../signing';
import { validate } from '../validation';
import { TokenRefused } from '../vault';
import { approvalFile, openConfigElection, party } from './elections';
import { directoryOf, held } from './officer';
import { tokenRefused, verbRefusal } from './refusals';

type Json = Readonly<Record<string, unknown>>;

const OUTCOMES = ['positive', 'negative'];
const TOKEN_ARGS = ['tokenFile', 'approvalToken'];

/** The call's arguments without the colocation label; any other key is `bad-arg`. */
function pick(args: Answer, allowed: readonly string[]): Json {
  const a = Object.fromEntries(Object.entries(args).filter(([k]) => k !== 'peer'));
  if (Object.keys(a).some((k) => !allowed.includes(k))) throw verbRefusal('bad-arg');
  return a;
}

/** The published tally's root: an officer's seal on the root this peer counts, or null. */
function publishedRoot(all: PenLog, electionId: string): string | null {
  const r = resultsOf(all, electionId);
  if (r.status !== 'tallied') return null;
  return sealsOf(all, electionId).some((s) => (s.body as Json).root === r.tallyRoot)
    ? r.tallyRoot
    : null;
}

/** Upstream's certification row. */
function row(authority: string, c: Certification, proposals: readonly Rec[]): Answer[] {
  if (c.status === 'none') return [];
  const view = (p: Rec, status: string, at: number): Answer => {
    const b = p.body as Json;
    return {
      authorityId8: authority.slice(-8),
      outcome: b.outcome,
      status,
      statement: b.statement,
      electionRevision: 0,
      tallyRoot: b.root,
      certifiedAt: new Date(at).toISOString(),
    };
  };
  if (c.status === 'certified') {
    const p = proposals.find((x) => x.id === c.proposal) as Rec;
    return [view(p, 'certified', c.at)];
  }
  // Upstream keeps one certification per authority: the first proposal waiting.
  const p = proposals.find((x) => x.id === c.proposals[0]?.id) as Rec;
  return [view(p, 'pending', p.stamp)];
}

/** The election's certification, read over everything this peer holds. */
function certificationOf(
  all: PenLog,
  electionId: string,
): { e: ElectionBody | null; c: Certification; proposals: Rec[] } {
  const e = electionIn(all, electionId);
  if (!e) return { e, c: { status: 'none' }, proposals: [] };
  const c = certification(all, e, electionId, publishedRoot(all, electionId));
  const proposals = all
    .records()
    .filter((r) => (r.body as Json | undefined)?.election === electionId);
  return { e, c, proposals };
}

async function certifications(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const a = pick(args, ['network', 'election']);
  party(peer);
  const { authority, election } = await openConfigElection(peer, a);
  const id = election.body.election;
  const { c, proposals } = certificationOf(PenLog.of(await peer.storage.log()), id);
  return {
    electionId: id,
    certifications: row(authority, c, proposals),
    ms: Math.round(performance.now() - began),
  };
}

async function certifyElection(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const a = pick(args, ['network', 'election', 'outcome', 'statement', ...TOKEN_ARGS]);
  party(peer);
  if (typeof a.outcome !== 'string' || !OUTCOMES.includes(a.outcome))
    throw verbRefusal('outcome-required');
  if (a.statement !== undefined && typeof a.statement !== 'string') throw verbRefusal('bad-arg');
  const outcome = a.outcome as Outcome;
  const statement = (a.statement as string | undefined) ?? '';
  const tokenFile = approvalFile(a);
  const { authority, election, me } = await openConfigElection(peer, a);
  const id = election.body.election;

  // Upstream's signer preflight: the token must open the officer's key before anything is judged.
  if (peer.vault.publicKey() !== null) peer.authPrompts++;
  let secret: Uint8Array;
  try {
    ({ secret } = peer.vault.key(tokenFile));
  } catch (e) {
    if (e instanceof TokenRefused) throw tokenRefused(e.operation);
    throw e;
  }
  try {
    if (userIdOf(bytesToHex(signingPublicKey(secret))) !== me) throw tokenRefused('hold');
    if (statement.trim().length > STATEMENT_MAX) throw verbRefusal('statement-too-long');
    if (Date.now() < election.body.timeline.certificationStarts)
      throw verbRefusal('before-certification');
    const all = PenLog.of(await peer.storage.log());
    const root = publishedRoot(all, id);
    const { e, c } = certificationOf(all, id);
    if (root === null || !e) throw verbRefusal('no-tally');
    if (c.status === 'certified') throw verbRefusal('already-certified');
    if (c.status === 'waiting') throw verbRefusal('certification-pending');
    const now = Date.now();
    // Upstream's signer opens the key a second time for the one signature.
    peer.authPrompts++;
    const proposal = new Signer(me, 'person', secret).sign(
      proposeCertification(me, e, id, root, outcome, statement, now),
    );
    if (
      validate(proposal, all, {
        concepts: peer.concepts,
        directory: directoryOf(await held(peer)),
      }) !== 'valid'
    )
      throw verbRefusal('invalid-outcome');
    await peer.storage.append(proposal);
    await peer.replicate?.();
    const after = certificationOf(all.append(proposal), id);
    return {
      electionId: id,
      certification: row(authority, after.c, after.proposals)[0] ?? null,
      signatures: 1,
      ms: Math.round(performance.now() - began),
    };
  } finally {
    secret.fill(0);
  }
}

export const CERTIFY_VERBS: Registry = {
  certifications,
  'certify-election': certifyElection,
};
