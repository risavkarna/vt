/**
 * A peer's cadre owners (plan 2.1): the owner keys upstream keeps in a cadre's control database,
 * which say who may admit peers and sign the cadre's own rows. vt keeps them as the peer's local
 * state (deviation X8, ADR-0001 §4): an append-only file of JSON lines, `owners.log`, folded in
 * order, and the peer's own identity owner key in `owner.pub`, made once, its secret half in
 * `owner.key` (0600). Nothing here is replicated.
 *
 * @module
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { generateSigningKey, signingPublicKey } from '@cosys/crypto';

export interface Owner {
  readonly key: string;
  readonly label: string | null;
}

type OwnerEvent =
  { readonly add: string; readonly label: string | null } | { readonly remove: string };

/** Upstream's `parseOwnerKey`: 32 bytes as base64url, 43 characters. */
export const OWNER_KEY = /^[A-Za-z0-9_-]{43}$/;

export class Owners {
  private readonly log: string;
  private readonly pub: string;
  private readonly secret: string;
  private folded: Owner[];

  constructor(private readonly peerDir: string) {
    this.log = join(peerDir, 'owners.log');
    this.pub = join(peerDir, 'owner.pub');
    this.secret = join(peerDir, 'owner.key');
    this.folded = Owners.fold(existsSync(this.log) ? readFileSync(this.log, 'utf8') : '');
  }

  private static fold(text: string): Owner[] {
    let owners: Owner[] = [];
    for (const line of text.split('\n')) {
      if (line === '') continue;
      const e = JSON.parse(line) as OwnerEvent;
      if ('add' in e) {
        if (!owners.some((o) => o.key === e.add))
          owners = [...owners, { key: e.add, label: e.label }];
      } else owners = owners.filter((o) => o.key !== e.remove);
    }
    return owners;
  }

  private record(e: OwnerEvent): void {
    mkdirSync(this.peerDir, { recursive: true, mode: 0o700 });
    appendFileSync(this.log, `${JSON.stringify(e)}\n`, { mode: 0o600 });
    this.folded = Owners.fold(readFileSync(this.log, 'utf8'));
  }

  /** This peer's identity owner key, made on first use. */
  identity(): string {
    if (existsSync(this.pub)) return readFileSync(this.pub, 'utf8').trim();
    mkdirSync(this.peerDir, { recursive: true, mode: 0o700 });
    const secret = generateSigningKey();
    try {
      const key = Buffer.from(signingPublicKey(secret)).toString('base64url');
      writeFileSync(this.secret, secret, { mode: 0o600, flag: 'wx' });
      writeFileSync(this.pub, `${key}\n`, { mode: 0o600, flag: 'wx' });
      return key;
    } finally {
      secret.fill(0);
    }
  }

  list(): readonly Owner[] {
    return this.folded;
  }

  keys(): string[] {
    return this.folded.map((o) => o.key);
  }

  /** Adds an owner; false when it is one already. */
  add(key: string, label: string | null): boolean {
    if (this.folded.some((o) => o.key === key)) return false;
    this.record({ add: key, label });
    return true;
  }

  /** Removes an owner; false when it is none. */
  remove(key: string): boolean {
    if (!this.folded.some((o) => o.key === key)) return false;
    this.record({ remove: key });
    return true;
  }
}
