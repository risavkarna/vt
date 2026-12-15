/**
 * An authority's registration intake (plan track 3; upstream `IntakeEngine`, read at a8b3835): its
 * intake policy, the REST registration bridge URL and the re-association mode, and each officer's
 * encryption key, to which a voter's private registration details are sealed.
 *
 * Upstream keeps the policy as numbered rows (`AuthorityIntakePolicy`, the greatest revision is in
 * force) and each key as a `UserEncryptionKey` row. vt writes the same as records: an
 * `intake_policy` of the authority, each revision superseding the one before, and a
 * `user_encryption_key` its user signs. An officer's key is current while no newer key of the same
 * user supersedes it.
 *
 * @module
 */

import { targets, type PenLog, type Rec } from '@cosys/meta';

import { AUTHORITY, INTAKE_POLICY, USER_ENCRYPTION_KEY, key } from '../concepts';
import { record } from '../records';

export type ReassociationMode = 'manual' | 'automatic';
export const REASSOCIATION_MODES: readonly ReassociationMode[] = ['manual', 'automatic'];

export interface IntakePolicyBody {
  readonly authority: string;
  readonly revision: number;
  /** The REST bridge's https URL, or `''` for none (records carry no null). */
  readonly restBridgeUrl: string;
  readonly reassociationMode: ReassociationMode;
}

export interface EncryptionKeyBody {
  readonly user: string;
  /** Upstream's `ENCRYPTION_KEY_ALG`. */
  readonly alg: 'x25519';
  /** The public key, hex. */
  readonly key: string;
}

export const ENCRYPTION_KEY_ALG = 'x25519';
export const REST_BRIDGE_URL_MAX = 2048;

const URL_SHAPE = /^https:\/\/([A-Za-z0-9.-]+)(:[0-9]{1,5})?([/?#][^\s]*)?$/;
const REFUSED_SUFFIXES = ['.localhost', '.local', '.lan', '.internal', '.home.arpa'];
const ipv4 = (a: number, b: number, c: number, d: number): number =>
  ((a * 256 + b) * 256 + c) * 256 + d;
const REFUSED_BLOCKS: readonly (readonly [number, number])[] = [
  [ipv4(0, 0, 0, 0), 8],
  [ipv4(10, 0, 0, 0), 8],
  [ipv4(100, 64, 0, 0), 10],
  [ipv4(127, 0, 0, 0), 8],
  [ipv4(169, 254, 0, 0), 16],
  [ipv4(172, 16, 0, 0), 12],
  [ipv4(192, 0, 0, 0), 24],
  [ipv4(192, 0, 2, 0), 24],
  [ipv4(192, 168, 0, 0), 16],
  [ipv4(198, 18, 0, 0), 15],
  [ipv4(198, 51, 100, 0), 24],
  [ipv4(203, 0, 113, 0), 24],
  [ipv4(224, 0, 0, 0), 4],
  [ipv4(240, 0, 0, 0), 4],
];

/** Upstream's rule: a host on the caller's own network, not a public bridge. */
export function privateOrLocalHost(host: string): boolean {
  const h = (host.endsWith('.') ? host.slice(0, -1) : host).toLowerCase();
  if (h.length === 0 || !h.includes('.')) return true;
  if (h === 'localhost' || REFUSED_SUFFIXES.some((s) => h.endsWith(s))) return true;
  const labels = h.split('.');
  if (labels.some((l) => l.startsWith('0x'))) return true;
  if (/^[0-9.]+$/.test(h)) {
    const canonical =
      labels.length === 4 &&
      labels.every((l) => /^(0|[1-9][0-9]{0,2})$/.test(l) && Number(l) <= 255);
    if (!canonical) return true;
    const [a, b, c, d] = labels.map(Number) as [number, number, number, number];
    const address = ipv4(a, b, c, d);
    return REFUSED_BLOCKS.some(
      ([net, prefix]) =>
        Math.floor(address / 2 ** (32 - prefix)) === Math.floor(net / 2 ** (32 - prefix)),
    );
  }
  return false;
}

/** Upstream's `isValidRestBridgeUrl`: https only, no userinfo or whitespace, a public host. */
export function validBridgeUrl(url: unknown): url is string {
  if (typeof url !== 'string' || url.length < 1 || url.length > REST_BRIDGE_URL_MAX) return false;
  const m = URL_SHAPE.exec(url);
  return m !== null && !privateOrLocalHost(m[1]!);
}

export const intakePolicyEntity = (authority: string): string =>
  `authority/${authority}/intake-policy`;
export const encryptionKeyEntity = (user: string, pub: string): string =>
  `user/${user}/encryption-key/${pub}`;

/** The policy in force: the greatest revision held, or upstream's default (revision 0). */
export function intakePolicyOf(
  log: PenLog,
  authority: string,
): {
  readonly revision: number;
  readonly restBridgeUrl: string | null;
  readonly reassociationMode: ReassociationMode;
  readonly record: Rec<IntakePolicyBody> | undefined;
} {
  const head = log
    .records()
    .filter(
      (r): r is Rec<IntakePolicyBody> =>
        r.concept === key(INTAKE_POLICY) && (r.body as IntakePolicyBody).authority === authority,
    )
    .sort(
      (a, b) => b.body.revision - a.body.revision || b.stamp - a.stamp || (a.id < b.id ? 1 : -1),
    )[0];
  if (!head)
    return { revision: 0, restBridgeUrl: null, reassociationMode: 'manual', record: undefined };
  return {
    revision: head.body.revision,
    restBridgeUrl: head.body.restBridgeUrl === '' ? null : head.body.restBridgeUrl,
    reassociationMode: head.body.reassociationMode,
    record: head,
  };
}

/** The next revision of the policy, superseding the one in force. */
export function reviseIntakePolicy(
  officer: string,
  log: PenLog,
  authority: string,
  change: { readonly restBridgeUrl: string | null; readonly reassociationMode: ReassociationMode },
  at: number,
): Rec<IntakePolicyBody> {
  const current = intakePolicyOf(log, authority);
  const authorityRecord = log
    .records()
    .find((r) => r.concept === key(AUTHORITY) && (r.body as { id?: unknown }).id === authority);
  if (!authorityRecord) throw new Error(`authority ${authority} is not held`);
  return record({
    concept: key(INTAKE_POLICY),
    author: officer,
    stamp: at,
    entity: intakePolicyEntity(authority),
    refs: [
      { role: 'of', target: authorityRecord.id },
      ...(current.record ? [{ role: 'supersedes', target: current.record.id }] : []),
    ],
    body: {
      authority,
      revision: current.revision + 1,
      restBridgeUrl: change.restBridgeUrl ?? '',
      reassociationMode: change.reassociationMode,
    },
  });
}

/** A user's current encryption key: the newest that no other of theirs supersedes. */
export function currentEncryptionKey(
  log: PenLog,
  user: string,
): Rec<EncryptionKeyBody> | undefined {
  const mine = log
    .records()
    .filter(
      (r): r is Rec<EncryptionKeyBody> =>
        r.concept === key(USER_ENCRYPTION_KEY) && (r.body as EncryptionKeyBody).user === user,
    );
  const superseded = new Set(mine.flatMap((r) => targets(r, 'supersedes')));
  return mine
    .filter((r) => !superseded.has(r.id))
    .sort((a, b) => b.stamp - a.stamp || (a.id < b.id ? 1 : -1))[0];
}

/** A user publishes an encryption key, superseding their current one if there is one. */
export function publishEncryptionKey(
  log: PenLog,
  user: string,
  userRecord: Rec,
  pub: string,
  at: number,
): Rec<EncryptionKeyBody> {
  const current = currentEncryptionKey(log, user);
  return record({
    concept: key(USER_ENCRYPTION_KEY),
    author: user,
    stamp: at,
    entity: encryptionKeyEntity(user, pub),
    refs: [
      { role: 'of', target: userRecord.id },
      ...(current ? [{ role: 'supersedes', target: current.id }] : []),
    ],
    body: { user, alg: ENCRYPTION_KEY_ALG, key: pub },
  });
}
