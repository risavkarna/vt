/**
 * The officer's dashboard browser verbs (plan 2.1, track 1), with upstream's arguments, refusals
 * and answers (`vote-cli/src/verbs/officer/dashboard-code.ts` and `dashboard-verbs.ts`, over
 * `workflows/src/authority/dashboard-pairing.ts` and `paired-browsers.ts`, read at a8b3835):
 *
 * - `dashboard-code` makes a browser pairing code: a statement the officer signs, with a single-use
 *   join code for the network this peer mints as the cadre's owner, written once to a 0600 file.
 *   The answer holds the file, the code's length and when the statement runs out; never the nonce.
 * - `paired-browsers` lists the pairings this peer made for this officer and network, newest
 *   first, each `waiting`, `removal-pending` or `removed` (upstream's `paired` needs the browser's
 *   machine in the cadre, which a test run never brings).
 * - `revoke-browser` revokes one pairing: a `PAIRING_REVOCATION` record the officer signs, once;
 *   a second call finds the record and signs nothing.
 *
 * The pairings are this peer's local state (`src/governance/pairing.ts`); the code's format is vt's
 * own (deviation X8: a cadre invitation in upstream, a vt pass here).
 *
 * @module
 */

import { dirname, isAbsolute } from 'node:path';

import { bytesToHex, randomBytes, sign, signingPublicKey } from '@cosys/crypto';
import type { Rec } from '@cosys/meta';

import { ADMIN, key } from '../concepts';
import type { Answer } from '../ctl/protocol';
import type { Peer, Registry } from '../daemon/peer';
import { userIdOf } from '../governance/found';
import { digestOf, encodeJoinCode, foundingOf, type JoinCode } from '../governance/join-code';
import {
  NONCE,
  PAIRING_CODE_PREFIX,
  PAIRING_LIFETIME_MS,
  PairedBrowsers,
  canonical,
  revocationRecord,
  revoked,
  stateOf,
} from '../governance/pairing';
import { sha256 } from '../records';
import { SecretFileRefused, secretTarget, writeSecret } from '../secret-files';
import { Signer } from '../signing';
import { TokenRefused } from '../vault';
import { APPROVAL_ARGS, approvalOf, officerKey, write } from './admin-change';
import { assertTestParty, held, networkByHash, openNetwork, pickArgs } from './officer';
import { Refusal, networkVerbError, tokenRefused, verbRefusal } from './refusals';

type Body = Readonly<Record<string, unknown>>;
const bodyOf = (r: Rec): Body => r.body as Body;
const NETWORK_HASH = /^[0-9a-f]{32}$/;
const ms = (began: number): number => Math.round(performance.now() - began);

const pairingsOf = (peer: Peer): PairedBrowsers => new PairedBrowsers(dirname(peer.secretsDir));

const secretPath = (path: string): string => {
  try {
    return secretTarget(path);
  } catch (e) {
    if (e instanceof SecretFileRefused) throw networkVerbError(e.code);
    throw e;
  }
};

/** Upstream's `checkArgs`: only these keys, each a string. */
function dashboardArgs(args: Answer): {
  networkHash: string;
  codeFile: string;
  tokenFile?: string;
} {
  const required = ['networkHash', 'codeFile'];
  const allowed = [...required, 'tokenFile'];
  if (Object.keys(args).some((k) => !allowed.includes(k))) throw networkVerbError('unknown-arg');
  for (const k of allowed) {
    if (!required.includes(k) && !Object.hasOwn(args, k)) continue;
    if (typeof args[k] !== 'string') throw networkVerbError('bad-arg', k);
  }
  return args as { networkHash: string; codeFile: string; tokenFile?: string };
}

/** The digest an officer signs to pair a browser: upstream's statement fields, in its order. */
const statementDigest = (s: {
  networkHash: string;
  userId: string;
  nonce: string;
  expiresAt: string;
  requesterPeerId: string;
}): Uint8Array =>
  new TextEncoder().encode(
    sha256(
      ['vt-pairing', s.networkHash, s.userId, s.nonce, s.expiresAt, s.requesterPeerId].join('|'),
    ),
  );

async function dashboardCode(peer: Peer, args: Answer): Promise<Answer> {
  const a = dashboardArgs(args);
  if (!NETWORK_HASH.test(a.networkHash)) throw networkVerbError('bad-network-hash');
  const codeFile = secretPath(a.codeFile);
  // Upstream's `resolveVerbApproval`: a token file is required.
  if (a.tokenFile === undefined) throw networkVerbError('token-required');
  if (!isAbsolute(a.tokenFile)) throw networkVerbError('secret-path-relative');
  // Upstream's `ensureAuthorityUser`: the key the device holds, unwrapped to check the token.
  let secret: Uint8Array;
  try {
    secret = peer.vault.key(a.tokenFile).secret;
  } catch (e) {
    if (e instanceof TokenRefused) throw tokenRefused(e.operation);
    throw e;
  }
  try {
    peer.authPrompts++;
    const pub = bytesToHex(signingPublicKey(secret));
    const me = userIdOf(pub);
    if (!peer.recentNetworks.includes(a.networkHash)) throw networkVerbError('network-unknown');
    const log = await held(peer);
    const net = networkByHash(log, a.networkHash);
    if (!net) throw networkVerbError('network-not-open');
    // Only the cadre's owner mints its own invitation (upstream's `startPairMintHost`).
    if (!peer.owners.keys().includes(peer.owners.identity())) throw networkVerbError('not-owner');
    const network = String(bodyOf(net).id);
    const authority = bodyOf(net).authority;
    // Upstream's anchor is the founding bundle's: none once the administration is revised.
    const admins = log
      .records()
      .filter((r) => r.concept === key(ADMIN) && bodyOf(r).authority === authority);
    const founding = foundingOf(log.records(), network);
    if (admins.length !== 1 || founding.length === 0)
      throw networkVerbError('pairing-build-failed');
    const nonce = Buffer.from(randomBytes(16)).toString('base64url');
    const now = Date.now();
    const expiresAt = canonical(now + PAIRING_LIFETIME_MS);
    const requesterPeerId = peer.info.peerId;
    const statement = { networkHash: a.networkHash, userId: me, nonce, expiresAt, requesterPeerId };
    peer.authPrompts++;
    const sig = bytesToHex(sign(statementDigest(statement), secret));
    if (peer.relays.length === 0) throw networkVerbError('pairing-not-reachable');
    const pass = peer.cadre.mint(a.networkHash, 1, PAIRING_LIFETIME_MS);
    const join: JoinCode = {
      v: 2,
      network,
      networkHash: a.networkHash,
      name: String(bodyOf(net).name),
      digest: digestOf(founding),
      founder: { user: founding[0]!.author, key: pub },
      invitation: pass,
      members: peer.relays.map((r) => `${r}/p2p-circuit/p2p/${peer.info.peerId}`),
    };
    const code =
      PAIRING_CODE_PREFIX +
      Buffer.from(
        JSON.stringify({
          statement: { ...statement, keyPub: pub, sig },
          joinCode: encodeJoinCode(join),
        }),
      ).toString('base64url');
    pairingsOf(peer).record({
      nonce,
      userId: me,
      networkHash: a.networkHash,
      inviteKey: pass.key,
      mintedAt: now,
      expiresAt,
      label: null,
    });
    try {
      writeSecret(codeFile, code);
    } catch (e) {
      if (e instanceof SecretFileRefused) throw networkVerbError(e.code);
      throw e;
    }
    return { codeFile, chars: code.length, expiresAt };
  } finally {
    secret.fill(0);
  }
}

async function pairedBrowsers(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  pickArgs(args, ['network']);
  assertTestParty(peer);
  const { me, hash } = await openNetwork(peer, args['network']);
  const now = Date.now();
  const browsers = pairingsOf(peer)
    .list()
    .filter((e) => e.userId === me && e.networkHash === hash)
    .flatMap((e) => {
      const state = stateOf(e, now);
      return state === null
        ? []
        : [{ nonce: e.nonce, label: e.label, state, mintedAt: e.mintedAt, lastSeenAt: null }];
    })
    .sort((x, y) => y.mintedAt - x.mintedAt);
  return { browsers, ms: ms(began) };
}

/** Upstream's `PairedBrowserRemoveError`: a fixed message, no code. */
const removeError = (message: string): Refusal =>
  new Refusal('PairedBrowserRemoveError', '', `paired browsers: ${message}`);

async function revokeBrowser(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  pickArgs(args, ['network', 'nonce', ...APPROVAL_ARGS]);
  assertTestParty(peer);
  const nonce = args['nonce'];
  if (typeof nonce !== 'string' || !NONCE.test(nonce)) throw verbRefusal('nonce-required');
  const token = approvalOf(args);
  const { me, hash, net } = await openNetwork(peer, args['network']);
  const secret = officerKey(peer, token);
  try {
    const pairings = pairingsOf(peer);
    const entry = pairings.list().find((e) => e.nonce === nonce);
    if (!entry) throw removeError('no such pairing on this phone');
    if (entry.networkHash !== hash) throw removeError('the pairing belongs to another network');
    if (entry.userId !== me)
      throw removeError('the signer is not the officer who paired this browser');
    if ((entry.removal ?? 'none') === 'done') return outcome(nonce, 'removed', 0, began);
    let signatures = 0;
    // An existing revocation returns without signing, so a second call makes no prompt.
    if (!revoked((await held(peer)).records(), me, nonce)) {
      const at = Date.now();
      await write(
        peer,
        [revocationRecord(me, nonce, String(bodyOf(net).id), at)],
        new Signer(me, 'person', secret),
      );
      signatures = 1;
    }
    if ((entry.removal ?? 'none') === 'none') pairings.markRevoked(nonce, Date.now());
    return outcome(nonce, 'removal-pending', signatures, began);
  } finally {
    secret.fill(0);
  }
}

const outcome = (nonce: string, state: string, signatures: number, began: number): Answer => ({
  nonce,
  outcome: state,
  signatures,
  ms: ms(began),
});

export const DASHBOARD_CODE_VERBS: Registry = { 'dashboard-code': dashboardCode };
export const PAIRED_BROWSER_VERBS: Registry = {
  'paired-browsers': pairedBrowsers,
  'revoke-browser': revokeBrowser,
};
