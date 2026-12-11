/**
 * The RFC 3161 verifier (ADR-0003, settled 2026-12-11: our own parser, no dependency, tested against
 * tokens `openssl ts` makes). It reads only what checking a time-stamp token needs, and refuses
 * anything else:
 *
 * - **DER**, definite lengths only, as RFC 3161 and CMS require of a signed token.
 * - **The token** is a CMS `SignedData` (RFC 5652) whose content is a `TSTInfo` (RFC 3161 §2.4.2). A
 *   whole `TimeStampResp` is taken too, if its status is granted (0 or 1).
 * - **The imprint** must be SHA-256 of the witnessed digest's bytes, equal to `digest`.
 * - **The certificate** must be in the token (`certReq`) and its SHA-256 must be the one the
 *   election pins. Its validity must cover `genTime`, and it must be the signer's (issuer and serial,
 *   or subject key identifier).
 * - **The signed attributes** must name `TSTInfo` as the content type and carry the content's digest;
 *   the signature over them must verify under the certificate's key: RSA PKCS #1 v1.5 or ECDSA, with
 *   SHA-256, SHA-384 or SHA-512, through `node:crypto`.
 *
 * It answers `genTime` in ms since the epoch, or null. It never throws on bad input.
 *
 * @module
 */

import { createHash, createPublicKey, verify as verifySig } from 'node:crypto';

import type { Rfc3161Verifier } from './tsa';

/** One DER element: its tag byte, its whole encoding, and its contents. */
interface Der {
  readonly tag: number;
  readonly all: Uint8Array;
  readonly body: Uint8Array;
}

class Bad extends Error {}

const fail = (why: string): never => {
  throw new Bad(why);
};

/** Reads the element at `at`; `end` is where its parent ends. */
function read(buf: Uint8Array, at: number, end = buf.length): { el: Der; next: number } {
  if (at + 2 > end) fail('truncated');
  const tag = buf[at] as number;
  if ((tag & 0x1f) === 0x1f) fail('high tag numbers are not used here');
  let len = buf[at + 1] as number;
  let p = at + 2;
  if (len & 0x80) {
    const n = len & 0x7f;
    if (n === 0 || n > 4) fail('indefinite or oversized length');
    if (p + n > end) fail('truncated');
    len = 0;
    for (let i = 0; i < n; i++) len = len * 256 + (buf[p + i] as number);
    if (len < 0x80 || (buf[p] as number) === 0) fail('length not minimal');
    p += n;
  }
  if (p + len > end) fail('truncated');
  return {
    el: { tag, all: buf.subarray(at, p + len), body: buf.subarray(p, p + len) },
    next: p + len,
  };
}

/** The children of a constructed element. */
function kids(el: Der): Der[] {
  if (!(el.tag & 0x20)) fail('not constructed');
  const out: Der[] = [];
  for (let p = 0; p < el.body.length;) {
    const { el: k, next } = read(el.body, p);
    out.push(k);
    p = next;
  }
  return out;
}

function one(buf: Uint8Array): Der {
  const { el, next } = read(buf, 0);
  if (next !== buf.length) fail('trailing bytes');
  return el;
}

const TAG = {
  INT: 0x02,
  OCTETS: 0x04,
  OID: 0x06,
  SEQ: 0x30,
  SET: 0x31,
  GENTIME: 0x18,
  UTCTIME: 0x17,
};

function want(el: Der | undefined, tag: number): Der {
  if (!el || el.tag !== tag) return fail(`expected tag ${tag.toString(16)}`);
  return el;
}

function oid(el: Der | undefined): string {
  const b = want(el, TAG.OID).body;
  if (b.length === 0) fail('empty oid');
  const parts: number[] = [];
  let v = 0;
  for (const byte of b) {
    v = v * 128 + (byte & 0x7f);
    if (!(byte & 0x80)) {
      parts.push(v);
      v = 0;
    }
  }
  const first = parts.shift() as number;
  const head = first < 80 ? [Math.floor(first / 40), first % 40] : [2, first - 80];
  return [...head, ...parts].join('.');
}

const hex = (b: Uint8Array): string => Buffer.from(b).toString('hex');
const same = (a: Uint8Array, b: Uint8Array): boolean => Buffer.from(a).equals(Buffer.from(b));

const OID = {
  signedData: '1.2.840.113549.1.7.2',
  tstInfo: '1.2.840.113549.1.9.16.1.4',
  contentType: '1.2.840.113549.1.9.3',
  messageDigest: '1.2.840.113549.1.9.4',
  subjectKeyId: '2.5.29.14',
};

const HASHES: Readonly<Record<string, string>> = {
  '2.16.840.1.101.3.4.2.1': 'sha256',
  '2.16.840.1.101.3.4.2.2': 'sha384',
  '2.16.840.1.101.3.4.2.3': 'sha512',
};

/** Signature algorithms: the hash each fixes, or '' when the digest algorithm decides (rsaEncryption). */
const SIGS: Readonly<Record<string, string>> = {
  '1.2.840.113549.1.1.1': '',
  '1.2.840.113549.1.1.11': 'sha256',
  '1.2.840.113549.1.1.12': 'sha384',
  '1.2.840.113549.1.1.13': 'sha512',
  '1.2.840.10045.4.3.2': 'sha256',
  '1.2.840.10045.4.3.3': 'sha384',
  '1.2.840.10045.4.3.4': 'sha512',
};

function hashOf(algId: Der | undefined): string {
  const name = HASHES[oid(kids(want(algId, TAG.SEQ))[0])];
  return name ?? fail('unsupported hash');
}

/** `YYYYMMDDHHMMSS[.f+]Z` as ms. */
function genTime(el: Der | undefined): number {
  const s = Buffer.from(want(el, TAG.GENTIME).body).toString('latin1');
  const m = /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)(?:\.(\d{1,9}))?Z$/.exec(s);
  if (!m) return fail('bad GeneralizedTime');
  const [, y, mo, d, h, mi, se, frac] = m;
  const ms = frac ? Math.floor(Number(`0.${frac}`) * 1000) : 0;
  return Date.UTC(+y!, +mo! - 1, +d!, +h!, +mi!, +se!, ms);
}

/** A certificate's validity bound: UTCTime (RFC 5280 §4.1.2.5.1) or GeneralizedTime. */
function certTime(el: Der | undefined): number {
  if (el?.tag === TAG.GENTIME) return genTime(el);
  const s = Buffer.from(want(el, TAG.UTCTIME).body).toString('latin1');
  const m = /^(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)Z$/.exec(s);
  if (!m) return fail('bad UTCTime');
  const [, yy, mo, d, h, mi, se] = m;
  const y = +yy! >= 50 ? 1900 + +yy! : 2000 + +yy!;
  return Date.UTC(y, +mo! - 1, +d!, +h!, +mi!, +se!);
}

interface Cert {
  readonly serial: Uint8Array;
  readonly issuer: Uint8Array;
  readonly notBefore: number;
  readonly notAfter: number;
  readonly spki: Uint8Array;
  readonly skid: Uint8Array | null;
}

function parseCert(el: Der): Cert {
  const tbs = kids(want(kids(want(el, TAG.SEQ))[0], TAG.SEQ));
  let i = tbs[0]?.tag === 0xa0 ? 1 : 0;
  const serial = want(tbs[i++], TAG.INT).body;
  i++; // signature algorithm
  const issuer = want(tbs[i++], TAG.SEQ).all;
  const validity = kids(want(tbs[i++], TAG.SEQ));
  i++; // subject
  const spki = want(tbs[i++], TAG.SEQ).all;
  let skid: Uint8Array | null = null;
  for (const rest of tbs.slice(i)) {
    if (rest.tag !== 0xa3) continue;
    for (const ext of kids(want(kids(rest)[0], TAG.SEQ))) {
      const parts = kids(want(ext, TAG.SEQ));
      if (oid(parts[0]) !== OID.subjectKeyId) continue;
      const value = want(parts[parts.length - 1], TAG.OCTETS).body;
      skid = want(one(value), TAG.OCTETS).body;
    }
  }
  return {
    serial,
    issuer,
    notBefore: certTime(validity[0]),
    notAfter: certTime(validity[1]),
    spki,
    skid,
  };
}

/** The `TimeStampToken` in a token or a granted `TimeStampResp`. */
function tokenOf(top: Der): Der {
  const parts = kids(want(top, TAG.SEQ));
  if (parts[0]?.tag !== TAG.SEQ) return top;
  const status = kids(parts[0])[0];
  const code = want(status, TAG.INT).body;
  if (code.length !== 1 || (code[0] !== 0 && code[0] !== 1)) fail('time-stamp not granted');
  return want(parts[1], TAG.SEQ);
}

function check(token: Uint8Array, digest: string, pinnedCert: string): number {
  const ci = kids(tokenOf(one(token)));
  if (oid(ci[0]) !== OID.signedData) fail('not SignedData');
  const sd = kids(want(kids(want(ci[1], 0xa0))[0], TAG.SEQ));
  // version, digestAlgorithms, encapContentInfo, [0] certificates, [1] crls, signerInfos
  const eci = kids(want(sd[2], TAG.SEQ));
  if (oid(eci[0]) !== OID.tstInfo) fail('content is not TSTInfo');
  const content = want(kids(want(eci[1], 0xa0))[0], TAG.OCTETS).body;
  const tst = kids(want(one(content), TAG.SEQ));
  // version, policy, messageImprint, serialNumber, genTime, ...
  const imprint = kids(want(tst[2], TAG.SEQ));
  if (hashOf(imprint[0]) !== 'sha256') fail('imprint is not SHA-256');
  if (hex(want(imprint[1], TAG.OCTETS).body) !== digest.toLowerCase()) fail('imprint differs');
  const at = genTime(tst[4]);

  const certs = sd.find((k) => k.tag === 0xa0);
  if (!certs) return fail('the token carries no certificate');
  const pinned = kids(certs).find(
    (c) => createHash('sha256').update(c.all).digest('hex') === pinnedCert.toLowerCase(),
  );
  if (!pinned) return fail('the pinned certificate is not in the token');
  const cert = parseCert(pinned);
  if (at < cert.notBefore || at > cert.notAfter) fail('genTime outside the certificate validity');

  const signers = kids(want(sd[sd.length - 1], TAG.SET));
  if (signers.length !== 1) fail('one signer expected');
  const si = kids(want(signers[0], TAG.SEQ));
  // version, sid, digestAlgorithm, [0] signedAttrs, signatureAlgorithm, signature
  const sid = si[1];
  if (sid?.tag === TAG.SEQ) {
    const [issuer, serial] = kids(sid);
    if (!issuer || !same(issuer.all, cert.issuer) || !same(want(serial, TAG.INT).body, cert.serial))
      fail('the signer is not the pinned certificate');
  } else if (sid?.tag === 0x80) {
    if (!cert.skid || !same(sid.body, cert.skid)) fail('the signer is not the pinned certificate');
  } else fail('bad signer identifier');
  const hash = hashOf(si[2]);
  const attrs = want(si[3], 0xa0);
  let typeOk = false;
  let digestOk = false;
  for (const a of kids(attrs)) {
    const [type, values] = kids(want(a, TAG.SEQ));
    const vals = kids(want(values, TAG.SET));
    if (vals.length !== 1) fail('one attribute value expected');
    const t = oid(type);
    if (t === OID.contentType) typeOk = oid(vals[0]) === OID.tstInfo;
    if (t === OID.messageDigest)
      digestOk = same(want(vals[0], TAG.OCTETS).body, createHash(hash).update(content).digest());
  }
  if (!typeOk || !digestOk) fail('signed attributes do not bind the content');
  const sigAlg = SIGS[oid(kids(want(si[4], TAG.SEQ))[0])];
  if (sigAlg === undefined) fail('unsupported signature algorithm');
  if (sigAlg !== '' && sigAlg !== hash) fail('signature and digest algorithms disagree');
  const signed = Buffer.from(attrs.all);
  signed[0] = TAG.SET;
  const key = createPublicKey({ key: Buffer.from(cert.spki), format: 'der', type: 'spki' });
  if (!verifySig(hash, signed, key, want(si[5], TAG.OCTETS).body)) fail('bad signature');
  return at;
}

/** `verify` answers the token's `genTime` if it holds for `digest` under the pinned certificate. */
export const rfc3161: Rfc3161Verifier = {
  verify(token, digest, pinnedCert) {
    try {
      return check(token, digest, pinnedCert);
    } catch {
      return null;
    }
  },
};

/** Why a token does not verify, for the CLI and tests; null when it does. */
export function rfc3161Refusal(
  token: Uint8Array,
  digest: string,
  pinnedCert: string,
): string | null {
  try {
    check(token, digest, pinnedCert);
    return null;
  } catch (e) {
    return e instanceof Bad ? e.message : 'malformed token';
  }
}
