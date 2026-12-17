/**
 * The founding bundle (plan 2.1), with upstream's arguments, refusals and answers
 * (`vote-cli/src/verbs/officer/user-verbs.ts` `runExportFoundingBundle`, `runInspectFoundingBundle`,
 * `runImportFoundingBundle`, and `workflows/src/authority/founding-bundle.ts`, read at a8b3835):
 * a network's founding records, carried to another device as a file and checked there against
 * the fingerprint the person reads off the first.
 *
 * vt's bundle is its own: the founding records as signed, the network's name and hash, their
 * digest (`digestOf`, as a join code names it), and the exporter's signature over that digest.
 * Its fingerprint is the one `mint` gives. Upstream's bundle carries its tables' rows, so a bundle
 * opens only on the implementation that made it, as a share file does. Importing checks the
 * fingerprint, the signature and the digest before anything is stored, then takes each record
 * through the arrival door.
 *
 * @module
 */

import { bytesToHex, hexToBytes, sign } from '@cosys/crypto';
import { PenLog, type Rec } from '@cosys/meta';

import { ADMIN, USER_KEY, key } from '../concepts';
import type { Answer } from '../ctl/protocol';
import type { Peer } from '../daemon/peer';
import { Door } from '../door';
import { verifyEd25519 } from '../ed25519';
import { digestOf, fingerprintOf, foundingOf } from '../governance/join-code';
import { sha256 } from '../records';
import { Directory } from '../signing';
import { h16 } from '../conversion/network';
import { APPROVAL_ARGS, approvalOf, officerKey } from './admin-change';
import { assertTestParty, held as heldLog, openNetwork, pickArgs } from './officer';
import { Refusal, verbRefusal } from './refusals';
import { assertSecretTarget, readSecretSource, writeSecretFile } from './secrets';

type Body = Readonly<Record<string, unknown>>;
const bodyOf = (r: Rec): Body => r.body as Body;
const ms = (began: number): number => Math.round(performance.now() - began);

const FORMAT = 'cosys-vt/founding-bundle';
const VERSION = 1;
/** Upstream's `MAX_FOUNDING_BUNDLE_CHARS` order of size. */
const MAX_CHARS = 1 << 20;
const MEMBERS = [
  'format',
  'formatVersion',
  'network',
  'exportedAt',
  'digest',
  'records',
  'exporter',
];

interface Bundle {
  readonly format: string;
  readonly formatVersion: number;
  readonly network: { readonly id: string; readonly hash: string; readonly name: string };
  readonly exportedAt: number;
  readonly digest: string;
  readonly records: readonly Rec[];
  readonly exporter: {
    readonly userId: string;
    readonly signerKey: string;
    readonly signature: string;
  };
}

/** What the exporter signs: the network, the digest and when. */
const statement = (
  b: Omit<Bundle, 'exporter' | 'records'>,
  userId: string,
  key_: string,
): Uint8Array =>
  hexToBytes(
    sha256(
      JSON.stringify([
        b.format,
        b.formatVersion,
        b.network.hash,
        b.digest,
        b.exportedAt,
        userId,
        key_,
      ]),
    ),
  );

type Checked =
  { readonly ok: true; readonly bundle: Bundle } | { readonly ok: false; readonly reason: string };

/** Upstream's `parseFoundingBundle` then `verifyFoundingBundle`, with their reasons. */
function check(text: string, fingerprint?: string): Checked {
  if (text.length > MAX_CHARS) return { ok: false, reason: 'malformed' };
  let o: unknown;
  try {
    o = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'malformed' };
  }
  if (typeof o !== 'object' || o === null || Array.isArray(o))
    return { ok: false, reason: 'malformed' };
  const keys = Object.keys(o);
  if (!MEMBERS.every((m) => keys.includes(m)) || keys.length !== MEMBERS.length)
    return { ok: false, reason: 'malformed' };
  const b = o as Bundle;
  if (b.format !== FORMAT || b.formatVersion !== VERSION)
    return { ok: false, reason: 'unsupported-format' };
  if (!Array.isArray(b.records) || b.records.length === 0)
    return { ok: false, reason: 'malformed' };
  if (digestOf(b.records) !== b.digest) return { ok: false, reason: 'digest-mismatch' };
  if (fingerprint !== undefined && fingerprintOf(b.digest).replace(/ /g, '') !== fingerprint)
    return { ok: false, reason: 'anchor-mismatch' };
  const e = b.exporter;
  let signed = false;
  try {
    signed =
      typeof e?.signature === 'string' &&
      b.records.some(
        (r) =>
          r.concept === key(USER_KEY) &&
          bodyOf(r).user === e.userId &&
          bodyOf(r).key === e.signerKey,
      ) &&
      verifyEd25519(
        hexToBytes(e.signature),
        statement(b, e.userId, e.signerKey),
        hexToBytes(e.signerKey),
      );
  } catch {
    signed = false;
  }
  if (!signed) return { ok: false, reason: 'signature-invalid' };
  return { ok: true, bundle: b };
}

async function exportFoundingBundle(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  pickArgs(args, ['network', 'bundleFile', 'fingerprintFile', ...APPROVAL_ARGS]);
  assertTestParty(peer);
  const { bundleFile: b, fingerprintFile: f } = args;
  if (typeof b !== 'string') throw verbRefusal('bundle-file-required');
  if (typeof f !== 'string') throw verbRefusal('fingerprint-file-required');
  const bundleFile = assertSecretTarget(b);
  const fingerprintFile = assertSecretTarget(f);
  if (bundleFile === fingerprintFile) throw verbRefusal('secret-path-same');
  const token = approvalOf(args);
  const { log, net, hash, me } = await openNetwork(peer, args['network']);
  const secret = officerKey(peer, token);
  try {
    // Upstream's D-38: a revised administration carries no founding transaction to replay, so
    // the export refuses once the primary authority has more than one administration.
    const authority = bodyOf(net).authority;
    const admins = log
      .records()
      .filter((r) => r.concept === key(ADMIN) && bodyOf(r).authority === authority);
    if (admins.length > 1)
      throw new Refusal(
        'FoundingBundleExportError',
        'admin-revised',
        'founding bundle export refused: admin-revised',
      );
    const records = foundingOf(log.records(), String(bodyOf(net).id));
    const digest = digestOf(records);
    const signerKey = peer.vault.publicKey()!;
    const base = {
      format: FORMAT,
      formatVersion: VERSION,
      network: { id: String(bodyOf(net).id), hash, name: String(bodyOf(net).name) },
      exportedAt: Date.now(),
      digest,
    };
    peer.authPrompts++;
    const signature = bytesToHex(sign(statement(base, me, signerKey), secret));
    const bundle: Bundle = { ...base, records, exporter: { userId: me, signerKey, signature } };
    writeSecretFile(bundleFile, JSON.stringify(bundle));
    writeSecretFile(fingerprintFile, fingerprintOf(digest));
    return { bundleFile, fingerprintFile, signatures: 1, ms: ms(began) };
  } finally {
    secret.fill(0);
  }
}

async function inspectFoundingBundle(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  pickArgs(args, ['bundleFile']);
  assertTestParty(peer);
  const file = args['bundleFile'];
  if (typeof file !== 'string') throw verbRefusal('secret-path-relative');
  const c = check(readSecretSource(file));
  return c.ok
    ? { ok: true, networkName: c.bundle.network.name, reason: null, ms: ms(began) }
    : { ok: false, networkName: null, reason: c.reason, ms: ms(began) };
}

/** Upstream's `mapFoundingImportResult` state for a failure reason. */
const stateOf = (reason: string): string =>
  reason === 'anchor-mismatch' ? 'fingerprintMismatch' : 'invalidSignature';

async function importFoundingBundle(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  pickArgs(args, ['bundleFile', 'fingerprintFile']);
  assertTestParty(peer);
  const fp = args['fingerprintFile'];
  if (typeof fp !== 'string') throw verbRefusal('secret-path-relative');
  const fingerprint = readSecretSource(fp)
    .toLowerCase()
    .replace(/[\s-]+/g, '');
  if (!/^[0-9a-f]{16}$/.test(fingerprint)) throw verbRefusal('fingerprint-required');
  const file = args['bundleFile'];
  if (typeof file !== 'string') throw verbRefusal('secret-path-relative');
  const c = check(readSecretSource(file), fingerprint);
  if (!c.ok) throw verbRefusal(`import-${stateOf(c.reason)}`);
  const { bundle } = c;
  if (h16(bundle.network.id) !== bundle.network.hash) throw verbRefusal('import-invalidSignature');
  if (peer.recentNetworks.includes(bundle.network.hash))
    return { state: 'alreadyJoined', networkHash: bundle.network.hash, ms: ms(began) };
  // Each record through the arrival door, its signers the bundle's own keys.
  const directory = new Directory();
  for (const r of bundle.records)
    if (r.concept === key(USER_KEY))
      directory.add(String(bodyOf(r).user), String(bodyOf(r).key), 'person');
  const door = new Door(peer.storage, { concepts: peer.concepts, directory });
  for (const r of bundle.records) await door.arrive(r);
  const held = await heldLog(peer);
  if (!bundle.records.every((r) => held.get(r.id))) throw verbRefusal('import-genericError');
  peer.recents.founded(bundle.network.hash);
  return { state: 'success', networkHash: bundle.network.hash, ms: ms(began) };
}

export const FOUNDING_BUNDLE_VERBS = {
  'export-founding-bundle': exportFoundingBundle,
  'inspect-founding-bundle': inspectFoundingBundle,
  'import-founding-bundle': importFoundingBundle,
};
