/**
 * The officer's network revision verbs (verbs track 2), with upstream's arguments, order of checks,
 * refusals and answers (`vote-cli` `network-revision-verbs.ts`, read at a8b3835):
 * `propose-network-revision`, `cancel-network-revision`, `resend-network-revision` and
 * `apply-network-revision`. The first three are private drafts (deviation X9); applying signs
 * (`src/governance/network-revision.ts`). New relays come only from a 0600 `--relays-file`, and
 * answers carry the relay count only.
 *
 * @module
 */

import type { Rec } from '@cosys/meta';

import type { Answer } from '../ctl/protocol';
import type { Peer, Registry } from '../daemon/peer';
import { currentAdmin, holdersOf, thresholdOf } from '../governance/admin';
import {
  closeDraft,
  nextRevision,
  openProposals,
  proposalDraft,
  relayInvalid,
  revisedNetwork,
  settingsOf,
  type NetworkProposalBody,
  type NetworkSettings,
} from '../governance/network-revision';
import { Signer } from '../signing';
import { validate } from '../validation';
import { TokenRefused } from '../vault';
import { approvalFile } from './elections';
import { assertTestParty, directoryOf, held, openNetwork, pickArgs } from './officer';
import { readSecret } from './revisions';
import { tokenRefused, verbRefusal } from './refusals';

type Json = Readonly<Record<string, unknown>>;

/** Upstream's `PERSON_TEXT_RE`. */
const PERSON_TEXT = /^[\p{L}\p{N} .,'()&-]{1,80}$/u;
const URL = /^https?:\/\/[^\s]{1,2000}$/;
const COUNT = /^\d{1,2}$/;
const TOKEN_ARGS = ['tokenFile', 'approvalToken'];

/** Upstream's `listArg`: a comma list or a repeated flag, trimmed, blanks dropped. */
const listArg = (v: unknown): string[] =>
  v === undefined
    ? []
    : (Array.isArray(v) ? v : [v])
        .flatMap((x) => (typeof x === 'string' ? x.split(',') : [String(x)]))
        .map((p) => p.trim())
        .filter((p) => p.length > 0);

const since = (began: number): number => Math.round(performance.now() - began);

/** The proposal `network` shows: under the network's current name first, then the highest revision. */
function shown(
  proposals: readonly Rec<NetworkProposalBody>[],
  current: string,
): Rec<NetworkProposalBody> | undefined {
  const rank = (p: Rec<NetworkProposalBody>): number => (p.body.name === current ? 0 : 1);
  return [...proposals].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      b.body.revision - a.body.revision ||
      (a.body.name < b.body.name ? -1 : a.body.name > b.body.name ? 1 : 0),
  )[0];
}

/** The network's records with this officer's own drafts, and the proposal it shows. */
async function opened(peer: Peer, network: unknown) {
  const o = await openNetwork(peer, network);
  const drafts = (await peer.drafts.log()) as readonly Rec[];
  const all = [...o.log.records(), ...drafts];
  const current = String((o.net.body as Json).name);
  return { ...o, all, proposal: shown(openProposals(all), current) };
}

async function propose(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const a = args as Json;
  pickArgs(args, ['network', 'name', 'imageUrl', 'electionType', 'tsaCount', 'tsa', 'relaysFile']);
  assertTestParty(peer);
  if (a.name !== undefined && (typeof a.name !== 'string' || !PERSON_TEXT.test(a.name)))
    throw verbRefusal('name-invalid');
  if (
    a.imageUrl !== undefined &&
    (typeof a.imageUrl !== 'string' || (a.imageUrl !== '' && !URL.test(a.imageUrl)))
  )
    throw verbRefusal('image-url-invalid');
  if (a.electionType !== undefined && a.electionType !== 'o' && a.electionType !== 'a')
    throw verbRefusal('election-type-invalid');
  if (a.tsaCount !== undefined && (typeof a.tsaCount !== 'string' || !COUNT.test(a.tsaCount)))
    throw verbRefusal('tsa-count-invalid');
  const tsa = a.tsa === undefined ? undefined : listArg(a.tsa);
  if (tsa !== undefined && tsa.some((u) => !URL.test(u))) throw verbRefusal('tsa-invalid');
  const relays =
    a.relaysFile === undefined
      ? undefined
      : readSecret(a.relaysFile)
          .split('\n')
          .map((l) => l.trim())
          .filter((l) => l !== '');
  if (relays !== undefined && relays.some(relayInvalid)) throw verbRefusal('relay-invalid');
  if ([a.name, a.imageUrl, a.electionType, a.tsaCount, tsa, relays].every((v) => v === undefined))
    throw verbRefusal('change-required');

  const { net, all, me } = await opened(peer, a.network);
  const current = settingsOf(net);
  const imageUrl = typeof a.imageUrl === 'string' ? a.imageUrl : current.image?.url;
  const { image: _, ...rest } = current;
  const settings: NetworkSettings = {
    ...rest,
    ...(imageUrl ? { image: { url: imageUrl } } : {}),
    ...(typeof a.name === 'string' ? { name: a.name } : {}),
    ...(typeof a.electionType === 'string' ? { electionType: a.electionType } : {}),
    ...(typeof a.tsaCount === 'string' ? { tsaNeed: Number(a.tsaCount) } : {}),
    ...(tsa !== undefined ? { tsas: tsa.map((url) => ({ url })) } : {}),
    ...(relays !== undefined ? { relays } : {}),
  };
  const draft = proposalDraft(me, net, settings, nextRevision(all, settings.name), Date.now());
  await peer.drafts.append(draft);
  const after = await opened(peer, a.network);
  return {
    name: settings.name,
    revision: after.proposal?.body.revision ?? null,
    relays: settings.relays.length,
    ms: since(began),
  };
}

async function proposedOrRefuse(peer: Peer, network: unknown) {
  const o = await opened(peer, network);
  if (!o.proposal) throw verbRefusal('no-proposed-revision');
  return { ...o, proposal: o.proposal };
}

async function cancel(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  pickArgs(args, ['network']);
  assertTestParty(peer);
  const { proposal, me } = await proposedOrRefuse(peer, (args as Json).network);
  await peer.drafts.append(closeDraft(me, proposal, Date.now()));
  return { cancelled: proposal.body.revision, ms: since(began) };
}

async function resend(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  pickArgs(args, ['network']);
  assertTestParty(peer);
  const { proposal, me, net, all } = await proposedOrRefuse(peer, (args as Json).network);
  const now = Date.now();
  const { revision: previous, ...settings } = proposal.body;
  const revision = nextRevision(all, settings.name);
  await peer.drafts.append(proposalDraft(me, net, settings, revision, now));
  await peer.drafts.append(closeDraft(me, proposal, now));
  return { previous, revision, ms: since(began) };
}

async function apply(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const a = args as Json;
  pickArgs(args, ['network', ...TOKEN_ARGS]);
  assertTestParty(peer);
  const tokenFile = approvalFile(a);
  const { proposal, me, net, log } = await proposedOrRefuse(peer, a.network);
  if (peer.vault.publicKey() !== null) peer.authPrompts++;
  let secret: Uint8Array;
  try {
    ({ secret } = peer.vault.key(tokenFile));
  } catch (e) {
    if (e instanceof TokenRefused) throw tokenRefused(e.operation);
    throw e;
  }
  try {
    const now = Date.now();
    const authority = String((net.body as Json).authority);
    const admin = currentAdmin(log.records(), authority, now);
    if (!admin || !holdersOf(log.records(), admin, 'rn').includes(me))
      throw verbRefusal('not-an-officer');
    if (thresholdOf(admin, 'rn') > 1) throw verbRefusal('feature-not-available');
    const { revision: _, ...settings } = proposal.body;
    const signed = new Signer(me, 'person', secret).sign(revisedNetwork(me, net, settings, now));
    peer.authPrompts++;
    const all = await held(peer);
    if (validate(signed, all, { concepts: peer.concepts, directory: directoryOf(all) }) !== 'valid')
      throw verbRefusal('revision-invalid');
    await peer.storage.append(signed);
    await peer.drafts.append(closeDraft(me, proposal, now));
    return {
      applied: proposal.body.revision,
      name: settings.name,
      relays: settings.relays.length,
      signatures: 1,
      ms: since(began),
    };
  } finally {
    secret.fill(0);
  }
}

export const NETWORK_REVISION_VERBS: Registry = {
  'propose-network-revision': propose,
  'cancel-network-revision': cancel,
  'resend-network-revision': resend,
  'apply-network-revision': apply,
};
