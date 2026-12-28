/**
 * Dashboard browser pairings (plan 2.1, track 1), as upstream's `dashboard-pairing.ts` and
 * `paired-browsers.ts` keep them (`@votetorrent/workflows/authority`, read at a8b3835).
 *
 * An officer pairs a browser with a pairing code: a statement the officer signs (who, which
 * network, a fresh nonce, until when, which peer asks) together with a single-use join code for
 * the network. This peer remembers each pairing it made in `paired-browsers.log` beside its other
 * local state, as upstream keeps them in the phone's own store, never on the network. Revoking a
 * pairing is a `PAIRING_REVOCATION` record the officer signs over the user and the nonce, as
 * upstream's `DashboardPairingRevocation` row; a browser that reads one for its own pairing unpairs
 * itself. The local entry then waits for the browser's machine to leave (`removal-pending`).
 *
 * @module
 */

import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { randomBytes } from '@cosys/crypto';
import type { Rec } from '@cosys/meta';

import { PAIRING_REVOCATION, key } from '../concepts';
import { record } from '../records';

/** How long a pairing statement runs: upstream's `PAIRING_STATEMENT_LIFETIME_MS`, 14 minutes. */
export const PAIRING_LIFETIME_MS = 14 * 60_000;
/** How long an unused pairing still shows after it ran out: upstream's 10 minutes. */
export const UNUSED_GRACE_MS = 10 * 60_000;
/** A nonce: 16 random bytes, base64url without padding, as upstream makes it. */
export const NONCE = /^[A-Za-z0-9_-]{8,128}$/;
/** A fresh nonce, drawn again while it starts with a dash, so no command line reads it as a flag. */
export function newNonce(random: (n: number) => Uint8Array = randomBytes): string {
  for (;;) {
    const nonce = Buffer.from(random(16)).toString('base64url');
    if (!nonce.startsWith('-')) return nonce;
  }
}
/** A pairing code's prefix, vt's own. */
export const PAIRING_CODE_PREFIX = 'cosyspair1.';

export type Removal = 'none' | 'pending' | 'done';
export type BrowserState = 'waiting' | 'paired' | 'removal-pending' | 'removed';

export interface PairedBrowser {
  readonly nonce: string;
  readonly userId: string;
  readonly networkHash: string;
  /** The pass's public half: the browser's machine joins with it. */
  readonly inviteKey: string;
  readonly mintedAt: number;
  /** Upstream's 19-character canonical datetime, UTC without a zone. */
  readonly expiresAt: string;
  readonly label: string | null;
  readonly revokedAt?: number;
  readonly removal?: Removal;
}

/** Upstream's `canonical`: an instant as `YYYY-MM-DDTHH:MM:SS`, UTC, no zone. */
export const canonical = (ms: number): string => new Date(ms).toISOString().slice(0, 19);

/** This peer's pairings, kept as events: a pairing made, then its removal moving forward. */
export class PairedBrowsers {
  private readonly file: string;
  constructor(peerDir: string) {
    this.file = join(peerDir, 'paired-browsers.log');
  }

  list(): PairedBrowser[] {
    if (!existsSync(this.file)) return [];
    const byNonce = new Map<string, PairedBrowser>();
    for (const line of readFileSync(this.file, 'utf8').split('\n')) {
      if (line.trim() === '') continue;
      const e = JSON.parse(line) as
        | { kind: 'paired'; entry: PairedBrowser }
        | { kind: 'revoked'; nonce: string; at: number }
        | { kind: 'done'; nonce: string };
      if (e.kind === 'paired') {
        if (!byNonce.has(e.entry.nonce)) byNonce.set(e.entry.nonce, e.entry);
        continue;
      }
      const was = byNonce.get(e.nonce);
      if (!was) continue;
      if (e.kind === 'revoked' && (was.removal ?? 'none') === 'none')
        byNonce.set(e.nonce, { ...was, revokedAt: e.at, removal: 'pending' });
      if (e.kind === 'done') byNonce.set(e.nonce, { ...was, removal: 'done' });
    }
    return [...byNonce.values()];
  }

  record(entry: PairedBrowser): void {
    appendFileSync(this.file, `${JSON.stringify({ kind: 'paired', entry })}\n`, { mode: 0o600 });
  }

  markRevoked(nonce: string, at: number): void {
    appendFileSync(this.file, `${JSON.stringify({ kind: 'revoked', nonce, at })}\n`);
  }
}

/** Upstream's `derivePairedBrowserState`, for a browser whose machine has not joined. */
export function stateOf(entry: PairedBrowser, now: number): BrowserState | null {
  const removal = entry.removal ?? 'none';
  if (removal === 'done') return 'removed';
  const unusedOver = now > Date.parse(`${entry.expiresAt}Z`) + UNUSED_GRACE_MS;
  if (removal === 'pending') return unusedOver ? 'removed' : 'removal-pending';
  return unusedOver ? null : 'waiting';
}

/** The record revoking one pairing: by its officer, over the user and the nonce. */
export function revocationRecord(user: string, nonce: string, network: string, at: number): Rec {
  return record({
    concept: key(PAIRING_REVOCATION),
    author: user,
    stamp: at,
    entity: `user/${user}/pairing/${nonce}`,
    refs: [],
    body: { user, nonce, network },
  });
}

/** Whether `user` has revoked the pairing `nonce`, among the records held. */
export const revoked = (records: readonly Rec[], user: string, nonce: string): boolean =>
  records.some(
    (r) =>
      r.concept === key(PAIRING_REVOCATION) &&
      (r.body as { user?: unknown }).user === user &&
      (r.body as { nonce?: unknown }).nonce === nonce,
  );
