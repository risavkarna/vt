/**
 * Range summaries for a join that asks again (ADR-0010, amendment of 2026-12-17): a joiner that
 * holds part of the shared set sends a count and a short digest for each range of ids, and the
 * officer's peer sends only the ranges whose summary differs from its own, instead of the whole set.
 *
 * Record ids are SHA-256 hex, so their leading digits spread records evenly: a range is the ids
 * sharing their first `width` hex digits. The joiner picks the width from the size of the set (four
 * records to a range or more, at most 16³ ranges), lists only the ranges it holds anything in, and
 * a range it does not list holds nothing. What arrives is checked by the door as any record is;
 * a summary is only a hint of what to send, so a wrong or forged one costs a resend, never a check.
 *
 * @module
 */

import type { Rec } from '@cosys/meta';

import { sha256 } from './records';

export const RANGE_WIDTH_MAX = 3;
const DIGEST_HEX = 16;

export interface Ranges {
  /** How many leading hex digits of an id name its range. */
  readonly width: number;
  /** Each range the sender holds records in: its count and the head of its digest. */
  readonly sums: Readonly<Record<string, readonly [number, string]>>;
}

/** The width for a set of about `n` records: four or more records to a range. */
export function widthFor(n: number): number {
  let w = 1;
  while (w < RANGE_WIDTH_MAX && 16 ** w * 4 < n) w += 1;
  return w;
}

function bucketsOf(records: readonly Rec[], width: number): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const r of records) {
    const at = r.id.slice(0, width);
    const ids = out.get(at);
    if (ids) ids.push(r.id);
    else out.set(at, [r.id]);
  }
  return out;
}

const sumOf = (ids: string[]): readonly [number, string] => [
  ids.length,
  sha256(JSON.stringify([...ids].sort())).slice(0, DIGEST_HEX),
];

/** The summary of `records` at `width`. */
export function rangesOf(records: readonly Rec[], width: number): Ranges {
  const sums: Record<string, readonly [number, string]> = {};
  for (const [at, ids] of bucketsOf(records, width)) sums[at] = sumOf(ids);
  return { width, sums };
}

/** A summary as a joiner sent it, or `null` when it is not one. */
export function parseRanges(x: unknown): Ranges | null {
  if (typeof x !== 'object' || x === null) return null;
  const { width, sums } = x as { width?: unknown; sums?: unknown };
  if (typeof width !== 'number' || !Number.isInteger(width)) return null;
  if (width < 1 || width > RANGE_WIDTH_MAX) return null;
  if (typeof sums !== 'object' || sums === null || Array.isArray(sums)) return null;
  const entries = Object.entries(sums as Record<string, unknown>);
  if (entries.length > 16 ** width) return null;
  const hex = new RegExp(`^[0-9a-f]{${String(width)}}$`);
  const digest = new RegExp(`^[0-9a-f]{${String(DIGEST_HEX)}}$`);
  const out: Record<string, readonly [number, string]> = {};
  for (const [at, v] of entries) {
    if (!hex.test(at) || !Array.isArray(v) || v.length !== 2) return null;
    const [count, d] = v as [unknown, unknown];
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 1) return null;
    if (typeof d !== 'string' || !digest.test(d)) return null;
    out[at] = [count, d];
  }
  return { width, sums: out };
}

/** The records of `records` in a range whose summary differs from `theirs`, in their order. */
export function differing(records: readonly Rec[], theirs: Ranges): Rec[] {
  const mine = bucketsOf(records, theirs.width);
  const send = new Set<string>();
  for (const [at, ids] of mine) {
    const t = theirs.sums[at];
    const m = sumOf(ids);
    if (!t || t[0] !== m[0] || t[1] !== m[1]) send.add(at);
  }
  return records.filter((r) => send.has(r.id.slice(0, theirs.width)));
}
