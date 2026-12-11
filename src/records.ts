/**
 * Making records. An id is the SHA-256 of the record's canonical JSON without its id, so one id names
 * one record (the pen log refuses two records under one id) and equal content gives one id on every
 * device.
 *
 * Records are not signed yet: `author` names the party. Signatures over deterministic CBOR are plan
 * task 1.5 (ADR-0006); the arrival check is where they will be verified.
 *
 * @module
 */

import { createHash } from 'node:crypto';

import type { Rec, Relation } from '@cosys/meta';

/** JSON with object keys sorted at every depth, so equal values give equal text. */
export function canonicalJson(x: unknown): string {
  if (Array.isArray(x)) return `[${x.map(canonicalJson).join(',')}]`;
  if (x !== null && typeof x === 'object') {
    const o = x as Record<string, unknown>;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(x);
}

export const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

export interface Draft<B> {
  readonly concept: string;
  readonly author: string;
  readonly stamp: number;
  readonly entity: string;
  readonly refs?: readonly Relation[];
  readonly body: B;
}

/** The id of a record's content. */
export const idOf = (r: Omit<Rec, 'id'>): string => sha256(canonicalJson(r));

/** A record from its content, with its content id. */
export function record<B>(d: Draft<B>): Rec<B> {
  const content = {
    concept: d.concept,
    author: d.author,
    stamp: d.stamp,
    entity: d.entity,
    refs: d.refs ?? [],
    body: d.body,
  };
  return { id: idOf(content), ...content };
}
