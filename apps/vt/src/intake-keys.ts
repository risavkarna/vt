/**
 * An officer's intake keys: the X25519 keys a voter's private registration details are sealed to
 * (upstream `IntakeEngine.registerOfficerEncryptionKey`, read at a8b3835). As upstream's CLI keeps
 * them, they are not approval secrets: the device holds them at rest, and publishing one is what
 * the approval token signs.
 *
 * Each generation is two write-once files in the peer's vault directory (0700), local working state
 * under ADR-0001 §4: `intake/<n>.key`, the secret (0600), and `intake/<n>.pub`, written after it,
 * which says the generation exists. A newer generation never overwrites an older one, so an
 * envelope sealed to an old key can still be opened.
 *
 * @module
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { bytesToHex, randomBytes, x25519KeyPair } from '@cosys/crypto';

/** Upstream's `MAX_OFFICER_KEY_GENERATIONS`. */
export const MAX_GENERATIONS = 8;

/** Generations minted in this process, by intake folder: a reader of the keys knows to read again. */
const minted = new Map<string, number>();

export class IntakeKeys {
  private readonly dir: string;
  /** `vaultDir` is the peer's vault directory (`Vault.dir`). */
  constructor(vaultDir: string) {
    this.dir = resolve(vaultDir, 'intake');
  }

  /** The generations held, oldest first. */
  held(): number[] {
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir)
      .map((f) => /^(\d+)\.pub$/.exec(f)?.[1])
      .filter((g): g is string => g !== undefined)
      .map(Number)
      .sort((a, b) => a - b);
  }

  /** The newest generation's public key, hex, or `null` when none is held. */
  newest(): string | null {
    const gens = this.held();
    const g = gens[gens.length - 1];
    return g === undefined ? null : readFileSync(join(this.dir, `${g}.pub`), 'utf8').trim();
  }

  /** How many generations this process has minted in the folder. */
  mintedHere(): number {
    return minted.get(this.dir) ?? 0;
  }

  /** When the folder last changed (a generation was added), or 0 when there is none. */
  changedAt(): number {
    try {
      return statSync(this.dir).mtimeMs;
    } catch {
      return 0;
    }
  }

  /** The public keys of the generations held, hex, oldest first. */
  publics(): string[] {
    return this.held().map((g) => readFileSync(join(this.dir, `${g}.pub`), 'utf8').trim());
  }

  /** The secret of the generation whose public key is `pub`, or `null` when none is held. */
  secretFor(pub: string): Uint8Array | null {
    for (const g of this.held())
      if (readFileSync(join(this.dir, `${g}.pub`), 'utf8').trim() === pub)
        return new Uint8Array(readFileSync(join(this.dir, `${g}.key`)));
    return null;
  }

  /** Makes the next generation; the secret is written before the public key that announces it. */
  mint(): string {
    const gens = this.held();
    if (gens.length >= MAX_GENERATIONS)
      throw new Error(`the vault already holds the maximum ${MAX_GENERATIONS} key generations`);
    const g = gens.length === 0 ? 0 : (gens[gens.length - 1] as number) + 1;
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const seed = randomBytes(32);
    const pair = x25519KeyPair(seed);
    try {
      const once = { mode: 0o600, flag: 'wx' } as const;
      writeFileSync(join(this.dir, `${g}.key`), pair.secretKey, once);
      const pub = bytesToHex(pair.publicKey);
      writeFileSync(join(this.dir, `${g}.pub`), `${pub}\n`, once);
      minted.set(this.dir, (minted.get(this.dir) ?? 0) + 1);
      return pub;
    } finally {
      seed.fill(0);
      pair.secretKey.fill(0);
    }
  }
}
