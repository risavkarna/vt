/**
 * **The preview rendition: a small picture of an image attachment that fits the mailbox**
 * (founder, 2026-10-30; ADR-15 §5 as amended; PLAN M26-4).
 *
 * The mailbox carries no attachment bytes and caps a deposit at 96 KiB, so a photograph posted to
 * a cohort member the patient has no direct session with stays behind until one runs. What crosses
 * instead is a rendition: **640 px on the long edge, JPEG, under 70 KB before base64, with no EXIF
 * or other metadata**, derived at capture for image attachments only and deposited beside the row
 * as its own frame. The receiver shows it until the full file arrives over the direct path, which
 * replaces it. A file that is not an image sends no rendition.
 *
 * This module is the rule, and the rule only: the sizes, the quality ladder an encoder walks down
 * until a rendition fits, the check a rendition passes before it is kept or sent
 * (`renditionProblems`), and a byte-level strip of JPEG metadata (`stripJpegMetadata`), so a
 * photograph's GPS position cannot ride along whatever encoder made it. Encoding is the
 * platform's (the phone uses `expo-image-manipulator`); nothing here decodes a picture.
 *
 * @module
 */

/** The long edge, in pixels. A smaller image is not enlarged. */
export const RENDITION_LONG_EDGE = 640;

/** The most bytes a rendition may be, before the mailbox's base64. */
export const RENDITION_MAX_BYTES = 70 * 1024;

/** What every rendition is. */
export const RENDITION_MIME = 'image/jpeg';

/**
 * Qualities to try, highest first, until the rendition fits `RENDITION_MAX_BYTES`. At 640 px a
 * phone photograph fits at the first or second; the floor exists for a picture of fine texture
 * (a lab report's small print), and one that does not fit at the last is not sent.
 */
export const RENDITION_QUALITIES: readonly number[] = [0.7, 0.55, 0.4, 0.3, 0.2];

/** The image types a rendition is made from. Anything else sends none. */
export const RENDITION_SOURCES: readonly string[] = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
];

/** Whether an attachment of this type gets a rendition. */
export function hasRendition(mime: string): boolean {
  return RENDITION_SOURCES.includes(mime.toLowerCase());
}

/** The size a rendition of a `width` × `height` image is made at: the long edge at most 640. */
export function renditionSize(
  width: number,
  height: number,
): { readonly width: number; readonly height: number } {
  const long = Math.max(width, height);
  if (long <= RENDITION_LONG_EDGE || long <= 0) return { width, height };
  const scale = RENDITION_LONG_EDGE / long;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

// ── JPEG, read as markers ───────────────────────────────────────────────────────────────────

const SOI = 0xd8;
const EOI = 0xd9;
const SOS = 0xda;
/** APP0 (JFIF) is kept; APP1 to APP15 (EXIF, XMP, ICC, maker notes) and COM are metadata. */
const APP0 = 0xe0;
const APP15 = 0xef;
const COM = 0xfe;
/** Adobe's APP14 says how colour is transformed; dropping it can change the picture. */
const APP14 = 0xee;
/** Start-of-frame markers that carry the picture's size: every SOFn but DHT, JPG and DAC. */
const SOF = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

interface Segment {
  readonly marker: number;
  readonly start: number;
  readonly end: number;
}

/** The segments before the scan, or null when the bytes are not a well-formed JPEG header. */
function segments(bytes: Uint8Array): { readonly list: Segment[]; readonly scan: number } | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== SOI) return null;
  const list: Segment[] = [];
  let at = 2;
  while (at + 4 <= bytes.length) {
    if (bytes[at] !== 0xff) return null;
    let marker = bytes[at + 1]!;
    // Fill bytes before a marker are allowed.
    while (marker === 0xff && at + 2 < bytes.length) {
      at += 1;
      marker = bytes[at + 1]!;
    }
    if (marker === EOI) return null;
    if (marker === SOS) return { list, scan: at };
    const length = (bytes[at + 2]! << 8) | bytes[at + 3]!;
    if (length < 2 || at + 2 + length > bytes.length) return null;
    list.push({ marker, start: at, end: at + 2 + length });
    at += 2 + length;
  }
  return null;
}

/** The pixel size a JPEG declares, or null when it is not one. */
export function jpegSize(bytes: Uint8Array): { readonly width: number; readonly height: number } | null {
  const read = segments(bytes);
  if (read === null) return null;
  for (const segment of read.list) {
    if (!SOF.has(segment.marker) || segment.end - segment.start < 9) continue;
    const height = (bytes[segment.start + 5]! << 8) | bytes[segment.start + 6]!;
    const width = (bytes[segment.start + 7]! << 8) | bytes[segment.start + 8]!;
    return width > 0 && height > 0 ? { width, height } : null;
  }
  return null;
}

const isMetadata = (marker: number) =>
  marker === COM || (marker > APP0 && marker <= APP15 && marker !== APP14);

/** Whether a JPEG carries no metadata segment: no EXIF, no XMP, no ICC profile, no comment. */
export function isMetadataFree(bytes: Uint8Array): boolean {
  const read = segments(bytes);
  return read !== null && read.list.every((segment) => !isMetadata(segment.marker));
}

/**
 * The same JPEG without its metadata segments, the picture untouched. Throws when the bytes are
 * not a JPEG this can read, rather than passing them through unchecked.
 */
export function stripJpegMetadata(bytes: Uint8Array): Uint8Array {
  const read = segments(bytes);
  if (read === null) throw new Error('not a JPEG this can read');
  const kept = read.list.filter((segment) => !isMetadata(segment.marker));
  const size =
    2 + kept.reduce((sum, segment) => sum + segment.end - segment.start, 0) + bytes.length - read.scan;
  const out = new Uint8Array(size);
  out[0] = 0xff;
  out[1] = SOI;
  let at = 2;
  for (const segment of kept) {
    out.set(bytes.subarray(segment.start, segment.end), at);
    at += segment.end - segment.start;
  }
  out.set(bytes.subarray(read.scan), at);
  return out;
}

/** Why a rendition may not be kept or sent: each rule it breaks, or none. */
export type RenditionProblem = 'not_jpeg' | 'too_large' | 'too_wide' | 'metadata';

/** The rules a rendition passes on both sides: the sender's before it deposits, the receiver's before it keeps. */
export function renditionProblems(bytes: Uint8Array): readonly RenditionProblem[] {
  const size = jpegSize(bytes);
  if (size === null) return ['not_jpeg'];
  const problems: RenditionProblem[] = [];
  if (bytes.length > RENDITION_MAX_BYTES) problems.push('too_large');
  if (Math.max(size.width, size.height) > RENDITION_LONG_EDGE) problems.push('too_wide');
  if (!isMetadataFree(bytes)) problems.push('metadata');
  return problems;
}
