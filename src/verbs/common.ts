/**
 * The verbs every role serves: `readback` and `stop`. Each role's registry starts with these.
 *
 * `readback` answers in upstream's field names. Where upstream reports its libp2p and cadre state,
 * vt reports its own equivalent, as deviation X8 maps it (`docs/spec/deviations.md`): the link
 * fields describe the peer's courier box and its link to the relay, and the owner fields describe the officer keys that own
 * the peer's networks.
 *
 * @module
 */

import { sha256Hex } from '@cosys/crypto';

import { noArgs, type Answer, type Role } from '../ctl/protocol';
import type { Peer, Registry } from '../daemon/peer';
import { ADMIN_CHANGE_VERBS } from './admin-change';
import { KEYHOLDER_JOIN_VERBS, OFFICER_JOIN_VERBS } from './authority-join';
import { CERTIFY_VERBS } from './certify';
import { ELECTION_VERBS } from './elections';
import { VOTER_READ_VERBS } from './voter-reads';
import { DASHBOARD_CODE_VERBS, PAIRED_BROWSER_VERBS } from './dashboard';
import { MINT_VERBS, VOTER_JOIN_VERBS } from './join';
import { INTAKE_VERBS } from './intake';
import { KEYHOLDER_VERBS } from './keyholders';
import { DKG_VERBS } from './dkg';
import { RELEASE_VERBS } from './release';
import { RELEASE_WINDOW_VERBS } from './release-window';
import { KEYHOLDER_RESULTS_VERBS, OFFICER_RESULTS_VERBS } from './results';
import { KEYHOLDER_SEAT_VERBS } from './keyholder-seat';
import { NETWORK_REVISION_VERBS } from './network-revision';
import { REVISION_VERBS } from './revisions';
import { USER_REVISION_VERBS } from './revise-user';
import { TASK_VERBS } from './tasks';
import { INTAKE_CEREMONY_VERBS } from './intake-ceremony';
import { VOTER_CEREMONY_VERBS } from './voter-ceremony';
import { VOTER_CONTINUITY_VERBS } from './voter-continuity';
import { VOTER_ELIGIBILITY_VERBS } from './voter-eligibility';
import { VOTE_VERBS } from './vote';
import { SEND_VERBS } from './send';
import { VOTER_RESULTS_VERBS } from './voter-results';
import { BRIDGE_SYNC_VERBS } from './bridge-sync';
import { REGISTRANT_VERBS } from './registrants';
import { STATS_VERBS } from './stats';
import { REASSOCIATION_VERBS } from './reassociations';
import { INVITE_VERBS } from './invite';
import { AUTHORITY_CONFIG_VERBS } from './authority-config';
import { USER_KEY_VERBS } from './user-keys';
import { FOUNDING_BUNDLE_VERBS } from './founding-bundle';
import { SYNC_VERBS } from './sync-status';
import { CAPABILITY_VERBS, OWNER_VERBS } from './owners';
import { OFFICER_VERBS } from './officer';
import { REGISTRATION_POLICY_VERBS } from './registration-policy';

const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);

/** The first 8 hex of the SHA-256 of the sorted owner keys, one per line, then `:` and the count. */
export const ownerSetTag = (owners: readonly string[]): string =>
  `${sha256Hex(utf8([...owners].sort().join('\n'))).slice(0, 8)}:${owners.length}`;

const authority = (role: Role): boolean => role !== 'voter';

function readback(peer: Peer, args: Answer): Answer {
  noArgs(args);
  const { info, courier } = peer;
  const at = courier.status();
  const mem = process.memoryUsage();
  return {
    role: info.role,
    label: info.label,
    peerId8: info.peerId.slice(-8),
    bootN: info.bootN,
    recreated: info.recreated,
    circuitReady: at.viaRelay && at.directAddrs === 0,
    circuitViaRelay: at.viaRelay,
    circuitAddrs: at.relayAddrs,
    nonCircuitAddrs: at.directAddrs,
    controlConnections: at.connections,
    // Owner trust is `ok` while every owner key is one this peer pinned; with none, trivially.
    ownerSetTag: authority(info.role) ? ownerSetTag(peer.owners.keys()) : null,
    ownerTrust: authority(info.role) ? 'ok' : null,
    recentCount: peer.recentNetworks.length,
    recent0: peer.recentNetworks[0]?.slice(0, 8) ?? null,
    rssMb: Math.round(mem.rss / 1048576),
    heapUsedMb: Math.round(mem.heapUsed / 1048576),
    uptimeMs: Math.round(Date.now() - info.startedAt),
    authPrompts: peer.authPrompts,
    acceptTokenAttestations: info.acceptTokenAttestations,
  };
}

function stop(peer: Peer, args: Answer): Answer {
  noArgs(args);
  peer.stop('stop-verb');
  return { stopping: true };
}

export const COMMON: Registry = { readback, stop };

/** What each role serves today. The ratchet keeps this equal to the built rows of `verbs.md`. */
export const REGISTRIES: Readonly<Record<Role, Registry>> = {
  officer: {
    ...COMMON,
    ...OFFICER_VERBS,
    ...ADMIN_CHANGE_VERBS,
    ...INVITE_VERBS,
    ...RELEASE_WINDOW_VERBS,
    ...OFFICER_RESULTS_VERBS,
    ...AUTHORITY_CONFIG_VERBS,
    ...USER_KEY_VERBS,
    ...FOUNDING_BUNDLE_VERBS,
    ...SYNC_VERBS,
    ...OWNER_VERBS,
    ...CAPABILITY_VERBS,
    ...ELECTION_VERBS,
    ...REGISTRATION_POLICY_VERBS,
    ...INTAKE_VERBS,
    ...CERTIFY_VERBS,
    ...REVISION_VERBS,
    ...INTAKE_CEREMONY_VERBS,
    ...REGISTRANT_VERBS,
    ...STATS_VERBS,
    ...BRIDGE_SYNC_VERBS,
    ...REASSOCIATION_VERBS,
    ...MINT_VERBS,
    ...DASHBOARD_CODE_VERBS,
    ...PAIRED_BROWSER_VERBS,
    ...TASK_VERBS,
    ...KEYHOLDER_VERBS,
    ...NETWORK_REVISION_VERBS,
    ...USER_REVISION_VERBS,
    ...OFFICER_JOIN_VERBS,
  },
  keyholder: {
    ...COMMON,
    ...KEYHOLDER_JOIN_VERBS,
    ...KEYHOLDER_SEAT_VERBS,
    ...CAPABILITY_VERBS,
    ...DKG_VERBS,
    ...RELEASE_VERBS,
    ...KEYHOLDER_RESULTS_VERBS,
  },
  voter: {
    ...COMMON,
    ...VOTER_JOIN_VERBS,
    ...VOTER_READ_VERBS,
    ...VOTER_CEREMONY_VERBS,
    ...VOTER_CONTINUITY_VERBS,
    ...VOTER_ELIGIBILITY_VERBS,
    ...VOTE_VERBS,
    ...SEND_VERBS,
    ...VOTER_RESULTS_VERBS,
  },
};
