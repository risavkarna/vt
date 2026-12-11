/**
 * Timestamp authorities behind one interface (ADR-0003). Which protocol a real TSA speaks is
 * still open (RFC 3161 responses, or signed stamps from TSAs that are election parties), so vt
 * reads stamps only through this shape, and the tests use doubles of it.
 *
 * A stamp signs a domain-separated message naming the TSA, the digest it witnessed and the time it
 * gives, so a stamp made for one digest never verifies for another. The time of a witness seal is
 * read from verified stamps only (`@cosys/meta`'s `sealCounts`), never from the writer's clock.
 *
 * @module
 */

import { hexToBytes, verifySignature } from '@cosys/crypto';
import type { Attestation } from '@cosys/meta';

export interface Stamp {
  /** The TSA's name, as the election record declares it. */
  readonly tsa: string;
  /** Hex SHA-256 of what was witnessed. */
  readonly digest: string;
  /** The witnessed time, in ms since the epoch. */
  readonly at: number;
  /** Hex Ed25519 signature over `stampMessage`. */
  readonly sig: string;
}

export interface Tsa {
  readonly name: string;
  /** Hex Ed25519 public key. */
  readonly key: string;
  /** Asks for a stamp over `digest`; `now` is the asker's clock, which the TSA does not trust. */
  stamp(digest: string, now: number): Promise<Stamp | null>;
}

export const stampMessage = (tsa: string, digest: string, at: number): Uint8Array =>
  new TextEncoder().encode(`vt/tsa-stamp/1\n${tsa}\n${digest}\n${at}`);

export function stampValid(s: Stamp, key: string): boolean {
  try {
    return verifySignature(hexToBytes(s.sig), stampMessage(s.tsa, s.digest, s.at), hexToBytes(key));
  } catch {
    return false;
  }
}

/**
 * Asks every TSA and keeps the stamps that arrive within `waitMs`, verify under the declared key
 * and witness `digest`. A silent TSA costs the wait, never the outcome.
 */
export async function collectStamps(
  tsas: readonly Tsa[],
  digest: string,
  now: number,
  waitMs: number,
): Promise<Stamp[]> {
  const timeout = <T>(): Promise<T | null> => new Promise((r) => setTimeout(() => r(null), waitMs));
  const answers = await Promise.all(
    tsas.map((t) => Promise.race([t.stamp(digest, now).catch(() => null), timeout<Stamp>()])),
  );
  return answers.filter((s, i): s is Stamp => {
    const t = tsas[i];
    return (
      s !== null &&
      t !== undefined &&
      s.tsa === t.name &&
      s.digest === digest &&
      stampValid(s, t.key)
    );
  });
}

/** Stamps as a witness seal's attestations. */
export const attestations = (stamps: readonly Stamp[]): Attestation[] =>
  stamps.map((s) => ({ by: s.tsa, at: s.at }));

/**
 * The witness box (ADR-0003, settled 2026-12-11): one interface over both kinds of TSA an election
 * may declare. A **party** TSA signs `stampMessage` with its Ed25519 key, as above. An **RFC 3161**
 * TSA answers with a time-stamp token; its verifier checks the token's message imprint against the
 * digest and its signature against the certificate the election pins, and gives the token's
 * `genTime`. Either way the box yields the same attestation, so seals never see which kind spoke.
 *
 * vt has no RFC 3161 verifier yet: parsing CMS needs DER and X.509 code, which is a dependency or a
 * hand-written parser, and either needs its decision first. Until one is given, an RFC 3161 stamp is
 * refused with that reason, never accepted unchecked.
 */
export type TsaKind = 'party' | 'rfc3161';

export interface DeclaredTsa {
  readonly name: string;
  readonly kind: TsaKind;
  /** Party: hex Ed25519 public key. RFC 3161: hex SHA-256 of the pinned certificate. */
  readonly key: string;
}

export interface Rfc3161Stamp {
  readonly tsa: string;
  readonly digest: string;
  /** The DER time-stamp token, hex. */
  readonly token: string;
}

export type AnyStamp =
  ({ readonly kind: 'party' } & Stamp) | ({ readonly kind: 'rfc3161' } & Rfc3161Stamp);

/** Checks an RFC 3161 token: the witnessed time if it holds, or `null`. */
export interface Rfc3161Verifier {
  verify(token: Uint8Array, digest: string, pinnedCert: string): number | null;
}

export class WitnessBox {
  private readonly byName: ReadonlyMap<string, DeclaredTsa>;

  constructor(
    declared: readonly DeclaredTsa[],
    private readonly rfc3161: Rfc3161Verifier | null = null,
  ) {
    this.byName = new Map(declared.map((d) => [d.name, d]));
  }

  /** The attestation a stamp gives for `digest`, or why it gives none. */
  check(s: AnyStamp, digest: string): Attestation | string {
    const d = this.byName.get(s.tsa);
    if (!d) return `${s.tsa} is not a declared TSA`;
    if (d.kind !== s.kind) return `${s.tsa} is declared ${d.kind}, not ${s.kind}`;
    if (s.digest !== digest) return 'the stamp witnesses another digest';
    if (s.kind === 'party')
      return stampValid(s, d.key) ? { by: s.tsa, at: s.at } : 'bad stamp signature';
    if (!this.rfc3161) return 'no RFC 3161 verifier is configured';
    let at: number | null = null;
    try {
      at = this.rfc3161.verify(hexToBytes(s.token), digest, d.key);
    } catch {
      at = null;
    }
    return at === null ? 'the time-stamp token does not verify' : { by: s.tsa, at };
  }

  /** The attestations of the stamps that hold; the rest are dropped. */
  attest(stamps: readonly AnyStamp[], digest: string): Attestation[] {
    return stamps.flatMap((s) => {
      const a = this.check(s, digest);
      return typeof a === 'string' ? [] : [a];
    });
  }
}
