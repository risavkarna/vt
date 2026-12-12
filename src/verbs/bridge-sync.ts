/**
 * The officer's `bridge-sync`: one pass against the authority's REST registration bridge, in
 * upstream's arguments, order of checks, errors and answer (`vote-cli` `verbs/officer/bridge-verbs.ts`
 * over `workflows` `authority/registration-bridge.ts` and `vote-engine`'s
 * `RestRegistrationTransport`, read at a8b3835).
 *
 * The pass reads the bridge's decision notices (`GET /registration-decisions`; a failure there only
 * means the notices are unknown), lists its staged requests (`GET /staged-requests`; a failure there
 * fails the pass), takes the authority's well-formed ones, and posts back the decision of each one
 * the bridge has no notice for (`POST /registration-decisions`).
 *
 * A staged request is a document upstream signed in its own form, which vt's records cannot hold:
 * each one not already here counts as an error item rather than an import (deviation X8). A
 * refusal posted back carries no reason, since vt keeps only the reason's digest.
 *
 * @module
 */

import { performance } from 'node:perf_hooks';

import { targets, type PenLog, type Rec } from '@cosys/meta';

import { REGISTRATION_DECISION, key } from '../concepts';
import type { Answer } from '../ctl/protocol';
import type { Peer, Registry } from '../daemon/peer';
import { isCeremonyRequest, type CeremonyRequestBody } from '../election/ceremony';
import { intakePolicyOf, validBridgeUrl } from '../election/intake';
import { intakeParty, pickIntake, requireAuthority, requireNetwork, resolve } from './intake';
import { statusOf } from './intake-ceremony';
import { EngineError } from './refusals';

/** Upstream's `REST_BRIDGE_FETCH_TIMEOUT_MS`. */
const FETCH_TIMEOUT_MS = 15_000;
/** Upstream's `REST_SYNC_REQUEST_ID_PATTERN`. */
const REQUEST_ID = /^[A-Za-z0-9._:-]{1,128}$/;

const ms = (began: number): number => Math.round(performance.now() - began);

interface Fetched {
  readonly ok: boolean;
  readonly status: number;
  readonly body: unknown;
}

/** One exchange with the bridge, its body read under the same deadline. */
async function exchange(url: string, post?: unknown): Promise<Fetched> {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    ...(post === undefined
      ? {}
      : {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(post),
        }),
  });
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    body = undefined;
  }
  return { ok: res.ok, status: res.status, body };
}

interface Staged {
  readonly requestId: string;
  readonly init: { readonly id: string; readonly authorityId?: unknown };
}

/** Upstream's `isValidStagedDoc`: a request id, and an `init` whose id is that id. */
function isStaged(doc: unknown): doc is Staged {
  if (typeof doc !== 'object' || doc === null) return false;
  const d = doc as { requestId?: unknown; init?: unknown };
  if (typeof d.requestId !== 'string' || !REQUEST_ID.test(d.requestId)) return false;
  if (typeof d.init !== 'object' || d.init === null) return false;
  return (d.init as { id?: unknown }).id === d.requestId;
}

/** The request held here under a bridge's id, which is the registrant id it names. */
const localRequest = (all: PenLog, id: string): Rec<CeremonyRequestBody> | undefined =>
  all
    .records()
    .filter(isCeremonyRequest)
    .find((r) => r.body.registrant === id);

/** When a request was decided, from its latest decision. */
function decidedAt(all: PenLog, req: Rec): string | undefined {
  const stamps = all
    .records()
    .filter(
      (r) => r.concept === key(REGISTRATION_DECISION) && targets(r, 'decides').includes(req.id),
    )
    .map((r) => r.stamp);
  return stamps.length === 0 ? undefined : new Date(Math.max(...stamps)).toISOString();
}

async function bridgeSync(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const a = pickIntake(args, ['network', 'authority']);
  intakeParty(peer);
  requireNetwork(a);
  requireAuthority(a);
  const { all, authority } = await resolve(peer, String(a.network), String(a.authority));
  const url = intakePolicyOf(all, authority).restBridgeUrl;
  if (url === null || !validBridgeUrl(url))
    throw new EngineError('no registration bridge URL is configured');
  // Upstream's transport reads the notices from the URL without its trailing slashes; the
  // listing and the posts use the URL as saved.
  const base = url.replace(/\/+$/, '');

  let noticesKnown = true;
  const posted = new Set<string>();
  try {
    const n = await exchange(`${base}/registration-decisions`);
    const notices = (n.body as { notices?: unknown } | undefined)?.notices;
    if (!n.ok || !Array.isArray(notices)) throw new Error('notices');
    for (const x of notices) {
      const id = (x as { requestId?: unknown } | null)?.requestId;
      if (typeof id === 'string') posted.add(id);
    }
  } catch {
    noticesKnown = false;
    posted.clear();
  }

  let listing: Fetched;
  try {
    listing = await exchange(`${url}/staged-requests`);
  } catch {
    throw new EngineError('registration bridge listing failed');
  }
  if (!listing.ok)
    throw new EngineError(`registration bridge listing failed (status ${listing.status})`);
  // A body that is not JSON, or is JSON null, fails the listing as upstream's read of it does.
  if (listing.body === undefined || listing.body === null)
    throw new EngineError('registration bridge listing failed');
  const listed = (listing.body as { staged?: unknown }).staged;
  const staged = Array.isArray(listed) ? listed : [];

  const errors = new Set<string>();
  const accepted: Staged[] = [];
  for (const doc of staged) {
    if (!isStaged(doc) || doc.init.authorityId !== authority) continue;
    accepted.push(doc);
    if (localRequest(all, doc.requestId) === undefined) errors.add(doc.requestId);
  }

  let pending = 0;
  for (const doc of accepted) {
    if (posted.has(doc.requestId)) continue;
    const local = localRequest(all, doc.requestId);
    const status = local === undefined ? 'p' : statusOf(all, local);
    const at = local === undefined ? undefined : decidedAt(all, local);
    if (status === 'p' || at === undefined) continue;
    if (!noticesKnown) {
      pending += 1;
      continue;
    }
    try {
      const res = await exchange(`${url}/registration-decisions`, {
        requestId: doc.requestId,
        status,
        decidedAt: at,
      });
      if (!res.ok) errors.add(doc.requestId);
    } catch {
      errors.add(doc.requestId);
    }
  }
  if (noticesKnown)
    for (const doc of accepted) if (localRequest(all, doc.requestId) === undefined) pending += 1;

  return {
    imported: 0,
    pending,
    errors: errors.size,
    syncedAt: new Date().toISOString(),
    ms: ms(began),
  };
}

export const BRIDGE_SYNC_VERBS: Registry = { 'bridge-sync': bridgeSync };
