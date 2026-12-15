/**
 * An officer's signing key, sealed under the person's approval token (plan 2.1, ADR-0007: agents
 * draft, people sign). Holding the token stands in for the person: every use of the key reads the
 * token from its file and unseals the key, and nothing keeps the key between calls.
 *
 * The vault is a directory in the peer's (0700) holding three write-once files, local working
 * state under ADR-0001 §4: `token.check` binds the vault to the first token it was given,
 * `officer.key` is the key sealed under a key drawn from the token, and `officer.pub` is the public
 * key, read with no token. The first use makes the key (`provision`); every later one must give the
 * same token (`hold`).
 *
 * A token file is read as upstream reads one: not a link, a regular file this user owns with no
 * group or other bits, at most 256 characters, holding 32 to 64 bytes as hex or as base64url
 * without padding. Any fault refuses the use, and the refusal never names the file or the token.
 *
 * @module
 */

import {
  closeSync,
  constants,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

import {
  bytesToHex,
  constantTimeEqual,
  generateSigningKey,
  hexToBytes,
  hmacSha256,
  open,
  randomNonce,
  seal,
  signingPublicKey,
  NONCE_BYTES,
} from '@cosys/crypto';

/** Why a use of the key was refused, and which use it was. */
export class TokenRefused extends Error {
  constructor(readonly operation: 'provision' | 'hold') {
    super(`token signer refused (token-refused, ${operation})`);
  }
}

const MAX_TOKEN_TEXT = 256;
const HEX = /^[0-9a-fA-F]+$/;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);
const INFO = {
  check: utf8('cosys-vt/vault/1/token-check'),
  kek: utf8('cosys-vt/vault/1/key-sealing'),
  aad: utf8('cosys-vt/vault/1/officer'),
  recovery: utf8('cosys-vt/vault/1/recovery'),
  data: utf8('cosys-vt/vault/1/data/'),
};

/** The token in a private file, or `null` if the file is not one or holds no token. */
export function readTokenFile(path: string): Uint8Array | null {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch {
    return null;
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || (st.mode & 0o077) !== 0) return null;
    if (typeof process.getuid === 'function' && st.uid !== process.getuid()) return null;
    if (st.size > MAX_TOKEN_TEXT) return null;
    const text = readFileSync(fd, 'utf8').trim();
    let bytes: Uint8Array;
    if (text.length % 2 === 0 && HEX.test(text)) bytes = hexToBytes(text.toLowerCase());
    else if (BASE64URL.test(text) && text.length % 4 !== 1)
      bytes = new Uint8Array(Buffer.from(text, 'base64url'));
    else return null;
    return bytes.length >= 32 && bytes.length <= 64 ? bytes : null;
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

const readIfThere = (path: string): Uint8Array | null => {
  try {
    return new Uint8Array(readFileSync(path));
  } catch {
    return null;
  }
};

export class Vault {
  readonly dir: string;
  constructor(peerDir: string) {
    this.dir = join(peerDir, 'vault');
  }

  private path(name: string): string {
    return join(this.dir, name);
  }

  /** The officer's public key as hex, read with no token; `null` before one is made. */
  publicKey(): string | null {
    const pub = readIfThere(this.path('officer.pub'));
    return pub === null ? null : new TextDecoder().decode(pub).trim();
  }

  /**
   * The officer's signing key, unsealed with the token in the file `source` names, or with the
   * token a call carried; on the first use, made and sealed. Refuses a missing or unreadable token,
   * and any token but the first.
   */
  key(source: string | Uint8Array): { readonly secret: Uint8Array; readonly made: boolean } {
    const made = this.publicKey() === null;
    const operation = made ? 'provision' : 'hold';
    const token = typeof source === 'string' ? readTokenFile(source) : Uint8Array.from(source);
    if (token === null) throw new TokenRefused(operation);
    try {
      const check = hmacSha256(token, INFO.check);
      const kek = hmacSha256(token, INFO.kek);
      if (made) {
        mkdirSync(this.dir, { recursive: true, mode: 0o700 });
        const secret = generateSigningKey();
        const nonce = randomNonce();
        const sealed = seal(kek, nonce, secret, INFO.aad);
        const once = { mode: 0o600, flag: 'wx' } as const;
        writeFileSync(this.path('token.check'), check, once);
        writeFileSync(this.path('officer.key'), Buffer.concat([nonce, sealed]), once);
        // The public key last: its file is what says a key was made.
        writeFileSync(this.path('officer.pub'), `${bytesToHex(signingPublicKey(secret))}\n`, once);
        return { secret, made };
      }
      const stored = readIfThere(this.path('token.check'));
      if (stored === null || !constantTimeEqual(stored, check)) throw new TokenRefused(operation);
      const box = readIfThere(this.path('officer.key'));
      if (box === null || box.length <= NONCE_BYTES) throw new TokenRefused(operation);
      const secret = open(kek, box.slice(0, NONCE_BYTES), box.slice(NONCE_BYTES), INFO.aad);
      if (bytesToHex(signingPublicKey(secret)) !== this.publicKey())
        throw new TokenRefused(operation);
      return { secret, made };
    } catch (e) {
      if (e instanceof TokenRefused) throw e;
      throw new TokenRefused(operation);
    } finally {
      token.fill(0);
    }
  }

  /**
   * Seals `data` under the token that holds the key, bound to `label` (a voter's saved vote, upstream's
   * vote record sealed under the CLI's token-derived wrap key). Reads the token once; refuses any
   * token but the vault's.
   */
  sealData(source: string | Uint8Array, label: string, data: Uint8Array): Uint8Array {
    return this.withKek(source, (kek) => {
      const nonce = randomNonce();
      return new Uint8Array(Buffer.concat([nonce, seal(kek, nonce, data, this.aad(label))]));
    });
  }

  /** Opens what `sealData` sealed under `label`. Reads the token once; refuses a wrong token or box. */
  openData(source: string | Uint8Array, label: string, box: Uint8Array): Uint8Array {
    return this.withKek(source, (kek) => {
      if (box.length <= NONCE_BYTES) throw new TokenRefused('hold');
      return open(kek, box.slice(0, NONCE_BYTES), box.slice(NONCE_BYTES), this.aad(label));
    });
  }

  private aad(label: string): Uint8Array {
    return new Uint8Array([...INFO.data, ...utf8(label)]);
  }

  private withKek<T>(source: string | Uint8Array, withIt: (kek: Uint8Array) => T): T {
    const token = typeof source === 'string' ? readTokenFile(source) : Uint8Array.from(source);
    if (token === null) throw new TokenRefused('hold');
    const kek = hmacSha256(token, INFO.kek);
    try {
      const stored = readIfThere(this.path('token.check'));
      if (stored === null || !constantTimeEqual(stored, hmacSha256(token, INFO.check)))
        throw new TokenRefused('hold');
      return withIt(kek);
    } catch (e) {
      if (e instanceof TokenRefused) throw e;
      throw new TokenRefused('hold');
    } finally {
      token.fill(0);
      kek.fill(0);
    }
  }

  /**
   * The public half of the officer's recovery key (upstream's `vt.authority.recovery` alias), read
   * with no token; `null` before `add-key --recovery` makes one.
   */
  recoveryPublicKey(): string | null {
    const pub = readIfThere(this.path('recovery.pub'));
    return pub === null ? null : new TextDecoder().decode(pub).trim();
  }

  /**
   * Makes the recovery key, sealed under the same token as the signing key, which must be held
   * first. Its secret half never leaves the vault: nothing signs with it yet.
   */
  provisionRecovery(source: string | Uint8Array): string {
    if (this.recoveryPublicKey() !== null) throw new Error('the recovery key exists');
    const { secret: officer } = this.key(source);
    officer.fill(0);
    const token = typeof source === 'string' ? readTokenFile(source) : Uint8Array.from(source);
    if (token === null) throw new TokenRefused('hold');
    const secret = generateSigningKey();
    try {
      const kek = hmacSha256(token, INFO.kek);
      const nonce = randomNonce();
      const sealed = seal(kek, nonce, secret, INFO.recovery);
      const once = { mode: 0o600, flag: 'wx' } as const;
      writeFileSync(this.path('recovery.key'), Buffer.concat([nonce, sealed]), once);
      const pub = bytesToHex(signingPublicKey(secret));
      writeFileSync(this.path('recovery.pub'), `${pub}\n`, once);
      return pub;
    } finally {
      secret.fill(0);
      token.fill(0);
    }
  }
}
