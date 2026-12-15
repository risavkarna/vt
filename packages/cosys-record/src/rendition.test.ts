import { describe, expect, it } from 'vitest';

import {
  hasRendition,
  isMetadataFree,
  jpegSize,
  RENDITION_LONG_EDGE,
  RENDITION_MAX_BYTES,
  renditionProblems,
  renditionSize,
  stripJpegMetadata,
} from './rendition';

/**
 * The preview rendition's rules (PLAN M26-4): 640 px long edge, JPEG, under 70 KB, no metadata.
 *
 * The JPEGs here are built marker by marker. Nothing in this package decodes a picture, so a
 * well-formed header with a scan of the right length is what the rules read.
 */
function segment(marker: number, body: Uint8Array): Uint8Array {
  const length = body.length + 2;
  return Uint8Array.of(0xff, marker, length >> 8, length & 0xff, ...body);
}

const ascii = (text: string) => Uint8Array.from(text, (char) => char.charCodeAt(0));

function jpeg(
  options: { width?: number; height?: number; scanBytes?: number; exif?: boolean; comment?: boolean; xmp?: boolean } = {},
): Uint8Array {
  const { width = 640, height = 480, scanBytes = 20_000 } = options;
  const parts: Uint8Array[] = [Uint8Array.of(0xff, 0xd8)];
  parts.push(segment(0xe0, Uint8Array.of(...ascii('JFIF'), 0, 1, 1, 0, 0, 1, 0, 1, 0, 0)));
  if (options.exif === true) parts.push(segment(0xe1, Uint8Array.of(...ascii('Exif'), 0, 0, ...ascii('GPS 27.7N 85.3E'))));
  if (options.xmp === true) parts.push(segment(0xe1, ascii('http://ns.adobe.com/xap/1.0/\0<x/>')));
  if (options.comment === true) parts.push(segment(0xfe, ascii('taken at home')));
  parts.push(segment(0xdb, new Uint8Array(65)));
  parts.push(segment(0xc0, Uint8Array.of(8, height >> 8, height & 0xff, width >> 8, width & 0xff, 1, 1, 0x11, 0)));
  parts.push(segment(0xc4, new Uint8Array(20)));
  parts.push(segment(0xda, Uint8Array.of(1, 1, 0, 0, 0x3f, 0)));
  parts.push(new Uint8Array(scanBytes).fill(0x55));
  parts.push(Uint8Array.of(0xff, 0xd9));
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

describe('the rendition’s size', () => {
  it('brings the long edge to 640 either way round, and never enlarges', () => {
    expect(renditionSize(4000, 3000)).toEqual({ width: 640, height: 480 });
    expect(renditionSize(3000, 4000)).toEqual({ width: 480, height: 640 });
    expect(renditionSize(320, 200)).toEqual({ width: 320, height: 200 });
    expect(Math.max(...Object.values(renditionSize(12_000, 9)))).toBe(RENDITION_LONG_EDGE);
  });

  it('is made for images only', () => {
    expect(hasRendition('image/jpeg')).toBe(true);
    expect(hasRendition('image/HEIC')).toBe(true);
    for (const mime of ['application/pdf', 'audio/mp4', 'video/mp4', 'text/plain'])
      expect(hasRendition(mime)).toBe(false);
  });
});

describe('a rendition’s check (PLAN M26-4)', () => {
  it('passes a 640 px JPEG under 70 KB with no metadata', () => {
    const bytes = jpeg({ scanBytes: 60_000 });
    expect(bytes.length).toBeLessThan(RENDITION_MAX_BYTES);
    expect(jpegSize(bytes)).toEqual({ width: 640, height: 480 });
    expect(renditionProblems(bytes)).toEqual([]);
  });

  it('refuses one over 70 KB, by one byte', () => {
    const fits = jpeg({ scanBytes: 1000 });
    const over = jpeg({ scanBytes: 1000 + RENDITION_MAX_BYTES - fits.length + 1 });
    expect(over.length).toBe(RENDITION_MAX_BYTES + 1);
    expect(renditionProblems(over)).toEqual(['too_large']);
    const exact = jpeg({ scanBytes: 1000 + RENDITION_MAX_BYTES - fits.length });
    expect(renditionProblems(exact)).toEqual([]);
  });

  it('refuses one wider than 640 px, and anything that is not a JPEG', () => {
    expect(renditionProblems(jpeg({ width: 641 }))).toEqual(['too_wide']);
    expect(renditionProblems(jpeg({ height: 1600, width: 1200 }))).toEqual(['too_wide']);
    expect(renditionProblems(ascii('\x89PNG\r\n\x1a\n'))).toEqual(['not_jpeg']);
    expect(renditionProblems(new Uint8Array(0))).toEqual(['not_jpeg']);
  });

  it('refuses EXIF, XMP and comments, and strips them without touching the picture', () => {
    const tagged = jpeg({ exif: true, xmp: true, comment: true });
    expect(isMetadataFree(tagged)).toBe(false);
    expect(renditionProblems(tagged)).toEqual(['metadata']);
    const clean = stripJpegMetadata(tagged);
    expect(isMetadataFree(clean)).toBe(true);
    expect(renditionProblems(clean)).toEqual([]);
    expect(new TextDecoder('latin1').decode(clean)).not.toContain('GPS');
    // The scan and the frame survive byte for byte.
    expect(clean).toEqual(jpeg());
  });

  it('will not strip what it cannot read', () => {
    expect(() => stripJpegMetadata(ascii('not a picture'))).toThrow();
  });
});
