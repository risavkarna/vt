/**
 * Network revisions (verbs track 2), as upstream's `network-revision.ts` workflow and its network
 * engine's `proposeRevision`, `cancelRevision`, `resendRevision` and `applyRevision` make them (read
 * at a8b3835).
 *
 * Upstream writes a proposal, a cancellation and a resend unsigned. vt keeps each as a private draft
 * on the proposing officer's own peer (deviation X9): a `network_proposal` that `revises` the live
 * network, and a `network_proposal_close` that `closes` one. A proposal's revision number is one more
 * than the highest under its name, closed ones included. Applying signs: a new `network` record that
 * supersedes the live one, by an officer holding `rn` at a threshold of 1, and the proposal's close.
 *
 * @module
 */

import { targets, type Rec } from '@cosys/meta';

import { NETWORK, NETWORK_PROPOSAL, NETWORK_PROPOSAL_CLOSE, key } from '../concepts';
import { record } from '../records';

type Body = Readonly<Record<string, unknown>>;

/** The settings a revision carries: the network's own fields, the image optional. */
export interface NetworkSettings {
  readonly name: string;
  readonly image?: { readonly url: string };
  readonly relays: readonly string[];
  readonly tsas: readonly { readonly url: string }[];
  readonly tsaNeed: number;
  readonly electionType: string;
}

export interface NetworkProposalBody extends NetworkSettings {
  readonly revision: number;
}

const bodyOf = (r: Rec): Body => r.body as Body;

/** The settings of a network or proposal record. */
export function settingsOf(r: Rec): NetworkSettings {
  const b = bodyOf(r);
  const image = b.image as { url?: unknown } | undefined;
  return {
    name: String(b.name),
    ...(image && typeof image.url === 'string' ? { image: { url: image.url } } : {}),
    relays: (b.relays as string[]) ?? [],
    tsas: ((b.tsas as unknown[]) ?? []).map((t) =>
      typeof t === 'string' ? { url: t } : { url: String((t as { url?: unknown }).url) },
    ),
    tsaNeed: Number(b.tsaNeed),
    electionType: String(b.electionType),
  };
}

const BASE58 = '[1-9A-HJ-NP-Za-km-z]';
/** A base58btc peer id: an identity multihash of an Ed25519 key, or a SHA-256 one. */
const PEER_ID = new RegExp(`^(12D3KooW${BASE58}{44}|Qm${BASE58}{44}|16U${BASE58}{50,52})$`);
/** Protocols a relay address may name, and the shape of each one's value (`null`: none). */
const PROTOCOLS: Readonly<Record<string, RegExp | null>> = {
  ip4: /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/,
  ip6: /^[0-9a-fA-F:.]{2,45}$/,
  dns: /^[A-Za-z0-9.-]{1,253}$/,
  dns4: /^[A-Za-z0-9.-]{1,253}$/,
  dns6: /^[A-Za-z0-9.-]{1,253}$/,
  dnsaddr: /^[A-Za-z0-9.-]{1,253}$/,
  tcp: /^\d{1,5}$/,
  udp: /^\d{1,5}$/,
  p2p: PEER_ID,
  'p2p-circuit': null,
  ws: null,
  wss: null,
  tls: null,
  quic: null,
  'quic-v1': null,
  webtransport: null,
  webrtc: null,
  'webrtc-direct': null,
};

/**
 * Upstream's `findInvalidRelayAddress` for one address: whitespace, a `/p2p/` value that is not a
 * base58 peer id, or no multiaddr shape. vt reads the multiaddr protocols a relay uses.
 */
export function relayInvalid(address: string): boolean {
  if (/\s/.test(address) || !address.startsWith('/')) return true;
  const parts = address.slice(1).split('/');
  for (let i = 0; i < parts.length;) {
    const proto = parts[i]!;
    if (!Object.hasOwn(PROTOCOLS, proto)) return true;
    const shape = PROTOCOLS[proto];
    if (shape === null) {
      i += 1;
      continue;
    }
    const value = parts[i + 1];
    if (value === undefined || !shape!.test(value)) return true;
    if ((proto === 'tcp' || proto === 'udp') && Number(value) > 65535) return true;
    i += 2;
  }
  return parts.length === 0;
}

/** The open proposals among these records: those no close names. */
export function openProposals(records: readonly Rec[]): Rec<NetworkProposalBody>[] {
  const closed = new Set(
    records
      .filter((r) => r.concept === key(NETWORK_PROPOSAL_CLOSE))
      .flatMap((r) => targets(r, 'closes')),
  );
  return records.filter(
    (r): r is Rec<NetworkProposalBody> => r.concept === key(NETWORK_PROPOSAL) && !closed.has(r.id),
  );
}

/** Upstream's next revision under a name: one more than the highest, closed ones included. */
export function nextRevision(records: readonly Rec[], name: string): number {
  return (
    Math.max(
      -1,
      ...records
        .filter((r) => r.concept === key(NETWORK_PROPOSAL) && bodyOf(r).name === name)
        .map((r) => Number(bodyOf(r).revision)),
    ) + 1
  );
}

/** A proposal, unsigned: it revises the live network. */
export function proposalDraft(
  by: string,
  net: Rec,
  settings: NetworkSettings,
  revision: number,
  at: number,
): Rec<NetworkProposalBody> {
  return record({
    concept: key(NETWORK_PROPOSAL),
    author: by,
    stamp: at,
    entity: `${net.entity}/proposal/${encodeURIComponent(settings.name)}/${revision}`,
    refs: [{ role: 'revises', target: net.id }],
    body: { ...settings, revision },
  }) as Rec<NetworkProposalBody>;
}

/** A proposal closed: withdrawn, resent or applied. */
export function closeDraft(by: string, proposal: Rec<NetworkProposalBody>, at: number): Rec {
  return record({
    concept: key(NETWORK_PROPOSAL_CLOSE),
    author: by,
    stamp: at,
    entity: `${proposal.entity}/close`,
    refs: [{ role: 'closes', target: proposal.id }],
    body: { name: proposal.body.name, revision: proposal.body.revision, at },
  });
}

/** The applied revision: the network again, with the proposal's settings, superseding the live one. */
export function revisedNetwork(by: string, net: Rec, settings: NetworkSettings, at: number): Rec {
  const b = bodyOf(net);
  return record({
    concept: key(NETWORK),
    author: by,
    stamp: at,
    entity: net.entity,
    refs: [...net.refs.filter((x) => x.role === 'of'), { role: 'supersedes', target: net.id }],
    body: {
      id: b.id,
      authority: b.authority,
      name: settings.name,
      ...(settings.image ? { image: settings.image } : {}),
      relays: [...settings.relays],
      tsas: settings.tsas.map((t) => ({ url: t.url })),
      tsaNeed: settings.tsaNeed,
      electionType: settings.electionType,
    },
  });
}
