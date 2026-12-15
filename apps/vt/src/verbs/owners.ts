/**
 * The cadre owner verbs (plan 2.1), with upstream's arguments, refusals and answers
 * (`vote-cli/src/verbs/capability.ts`, `officer/owner-setup.ts`, `officer/dashboard-verbs.ts`, and
 * `workflows/src/authority/voter-invite.ts` and `cadre-owners.ts`, read at a8b3835), over the
 * peer's own owner list (`src/owners.ts`):
 *
 * - `capability` (officer and keyholder): can this peer mint voter join codes;
 * - `owner-setup`: make this peer's identity key the owner while the cadre has none;
 * - `owners`, `owner-key`, `add-owner`, `remove-owner`: read, hand over, add and remove owner keys.
 *   `remove-owner` completes the removal as upstream's does at `1261a4c`; at the pinned `a8b3835`
 *   upstream's removal fails (`remove-owner-failed`), so the verb is a deviation there (X8), and it
 *   refuses the last owner, its own key, and a caller that holds no owner key, as upstream's
 *   `removalBlock` does.
 *
 * @module
 */

import { noArgs, type Answer } from '../ctl/protocol';
import type { Peer } from '../daemon/peer';
import { OWNER_KEY, type Owner } from '../owners';
import { assertTestParty, pickArgs } from './officer';
import { networkVerbError, verbRefusal } from './refusals';
import { readSecretSource, writeSecretFile } from './secrets';

const LABEL = /^[\p{L}\p{N} .,'()#&/-]{1,64}$/u;
const TAIL = /^[A-Za-z0-9_-]{8}$/;
const tail8 = (s: string): string => s.slice(-8);
const ms = (began: number): number => Math.round(performance.now() - began);

type Capability = 'ready' | 'needs-owner-setup' | 'not-owner' | 'unavailable';

/** Upstream's `voterInviteCapability`. */
function capabilityOf(peer: Peer): Capability {
  const owners = peer.owners.keys();
  if (owners.length === 0) return 'needs-owner-setup';
  return owners.includes(peer.owners.identity()) ? 'ready' : 'not-owner';
}

async function capability(peer: Peer, args: Answer): Promise<Answer> {
  noArgs(args);
  return { capability: capabilityOf(peer) };
}

async function ownerSetup(peer: Peer, args: Answer): Promise<Answer> {
  if (Object.keys(args).length > 0) throw networkVerbError('unknown-arg');
  const before = capabilityOf(peer);
  if (before === 'not-owner') throw networkVerbError('not-owner');
  const self = peer.owners.identity();
  if (peer.owners.keys().length === 0) peer.owners.add(self, null);
  const owners = peer.owners.keys();
  return {
    capabilityBefore: before,
    capabilityAfter: capabilityOf(peer),
    ownerCount: owners.length,
    ownerIsIdentity: owners.includes(self),
  };
}

interface View {
  readonly owners: (Owner & { readonly isThisPeer: boolean })[];
  readonly thisPeerIsOwner: boolean;
}

/** Upstream's `readOwners`: this peer's key first, then by label, then by key. */
function viewOf(peer: Peer): View {
  const self = peer.owners.identity();
  const owners = peer.owners
    .list()
    .map((o) => ({ ...o, isThisPeer: o.key === self }))
    .sort(
      (a, b) =>
        Number(b.isThisPeer) - Number(a.isThisPeer) ||
        (a.label ?? '').localeCompare(b.label ?? '') ||
        a.key.localeCompare(b.key),
    );
  return { owners, thisPeerIsOwner: owners.some((o) => o.isThisPeer) };
}

/** Upstream's `removalBlock`. */
function blockOf(view: View, owner: View['owners'][number]): string | null {
  if (view.owners.length <= 1) return 'last-owner';
  if (owner.isThisPeer) return 'self';
  if (!view.thisPeerIsOwner) return 'not-an-owner';
  return null;
}

async function owners(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  pickArgs(args, []);
  assertTestParty(peer);
  const view = viewOf(peer);
  return {
    owners: view.owners.map((o) => ({
      key8: tail8(o.key),
      label: o.label,
      isThisPeer: o.isThisPeer,
      removable: blockOf(view, o) === null,
      block: blockOf(view, o),
    })),
    thisPeerIsOwner: view.thisPeerIsOwner,
    ms: ms(began),
  };
}

async function ownerKey(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  pickArgs(args, ['keyFile']);
  assertTestParty(peer);
  const file = args['keyFile'];
  if (typeof file !== 'string') throw verbRefusal('key-file-required');
  const key = peer.owners.identity();
  writeSecretFile(file, key);
  return { keyFile: file, key8: tail8(key), ms: ms(began) };
}

async function addOwner(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  pickArgs(args, ['keyFile', 'label']);
  assertTestParty(peer);
  const label = args['label'];
  if (label !== undefined && (typeof label !== 'string' || !LABEL.test(label)))
    throw verbRefusal('label-invalid');
  const file = args['keyFile'];
  if (typeof file !== 'string') throw verbRefusal('secret-path-relative');
  const raw = readSecretSource(file);
  const key = raw.trim();
  if (!OWNER_KEY.test(key)) throw verbRefusal('add-owner-invalid-key');
  if (!viewOf(peer).thisPeerIsOwner) throw verbRefusal('add-owner-not-an-owner');
  const trimmed = typeof label === 'string' ? label.trim().slice(0, 64) : '';
  const added = peer.owners.add(key, trimmed === '' ? null : trimmed);
  return { key8: tail8(raw), added, ms: ms(began) };
}

export const CAPABILITY_VERBS = { capability };

/**
 * Upstream's `runRemoveOwner` (`vote-cli/src/verbs/officer/dashboard-verbs.ts`, read at `1261a4c`),
 * which works since upstream's `7bd4d442`: an owner removes another owner by its last 8 characters,
 * and the last owner is never removable. vt keeps the owner set as its own local state (deviation
 * X8), so there is nothing to re-vouch and `removed` says whether the entry went.
 */
async function removeOwner(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  pickArgs(args, ['owner']);
  assertTestParty(peer);
  const tail = args['owner'];
  if (typeof tail !== 'string' || !TAIL.test(tail)) throw verbRefusal('owner-required');
  const view = viewOf(peer);
  const hits = view.owners.filter((o) => tail8(o.key) === tail);
  if (hits.length === 0) throw verbRefusal('owner-unknown');
  if (hits.length > 1) throw verbRefusal('owner-ambiguous');
  const block = blockOf(view, hits[0]!);
  if (block !== null) throw verbRefusal(`remove-owner-${block}`);
  const removed = peer.owners.remove(hits[0]!.key);
  return { key8: tail, removed, ms: ms(began) };
}

export const OWNER_VERBS = {
  'owner-setup': ownerSetup,
  owners,
  'owner-key': ownerKey,
  'add-owner': addOwner,
  'remove-owner': removeOwner,
};
