/**
 * The texts a payment request passes by hand (ADR-28 §3, calls 19 and 21): a person copies one
 * from her app and pastes it into another's, the way the pairing codes travel, by a message app, a
 * QR or a call. Shared by every app that asks, co-signs or pays, SOMA's personas and a business's
 * own desk app alike, so a text from one reads in the other. Each kind has its own prefix, so a
 * quote is never read as a request:
 *
 * - `quote`: a business's terms (`payQuoteSchema`), which a customer asks to have paid.
 * - `ask`: her request as she signed it, which only the business co-signs.
 * - `signed`: `{ request, listing }`, the request the business co-signed, back to her, with the
 *   business's signed directory listing beside it (ADR-28 §3 as amended 2026-11-06, PLAN M31-7).
 * - `card`: `{ request, listing }`, for the person who pays, whose app checks the payee against the
 *   listing and offers the listing's rails.
 *
 * The body is JSON in URL-safe base64. Nothing here signs or checks a signature.
 *
 * @module
 */
export const PAY_TEXT_KINDS = ['quote', 'ask', 'signed', 'card'] as const;
/** One of `PAY_TEXT_KINDS`. */
export type PayTextKind = (typeof PAY_TEXT_KINDS)[number];

const prefix = (kind: PayTextKind) => `cosys://pay/${kind}/1/`;

function toBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(text: string): string {
  const padded =
    text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4);
  const binary = atob(padded);
  return new TextDecoder().decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)));
}

/** The text a person copies. */
export function encodePayText(kind: PayTextKind, value: unknown): string {
  return `${prefix(kind)}${toBase64Url(JSON.stringify(value))}`;
}

/** The value a pasted text carries, if it is of this kind; null for anything else. */
export function decodePayText<T = unknown>(kind: PayTextKind, input: string): T | null {
  const text = input.replace(/\s+/g, '');
  if (!text.startsWith(prefix(kind))) return null;
  try {
    const value: unknown = JSON.parse(fromBase64Url(text.slice(prefix(kind).length)));
    return typeof value === 'object' && value !== null ? (value as T) : null;
  } catch {
    return null;
  }
}
