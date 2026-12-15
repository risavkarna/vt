/**
 * **The lens for `tombstone`: canonical JSON up to MACER, and MACER down as a view** (ADR-37 §12,
 * call N14; PLAN M56-8). Nothing already signed is rewritten. A tombstone signed over canonical
 * JSON keeps those bytes and that signature; a reader reads it through this pair, and a row written
 * as MACER's `tombstone` v2 is shown to a peer on version 1 through the downgrade.
 *
 * Version 1 is `tombstonePayloadSchema`: `targetId` (a ULID), `targetKind`, and an optional
 * `targetOccurredAt` (ISO 8601 with an offset). Version 2 is the spec's `Tombstone`
 * (`spec/Macer/Concepts/Tombstone.lean`) in the JSON projection `@cosys/macer` reads (the vectors'
 * `value`), with `v: 2`: the hidden row is a relation with the role `retracts` to its ULID, and its
 * time an `Instant` of UTC milliseconds and an offset in minutes, which keeps the original text
 * only when rendering those two would not give it back (`Z` for `+00:00`, a fraction finer than a
 * millisecond, an offset written without its colon).
 *
 * `downgrade ∘ upgrade` is the identity on every version 1 payload, by construction: the time
 * either renders back to its text or keeps it, and the ULID and the kind pass through.
 *
 * **Not registered.** `registerMigration(TOMBSTONE_V2)` would make every build say it reads
 * tombstones at version 2 when it opens a session (`payloadVersions`), and the health and clinic
 * rows a tombstone hides stay off the MACER wire until both pairing ceremonies have run (ADR-37
 * call 2). Registering it is the step that puts tombstones on that wire.
 *
 * @module
 */

import type { MigrationPair, Payload } from './versions';

const ISO =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(Z|([+-])(\d{2}):?(\d{2})?)$/;

const pad = (n: number, width: number) => String(n).padStart(width, '0');

/** An instant and its offset as ISO 8601: seconds always, milliseconds when there are any. */
export function renderInstant(utcMs: number, offsetMin: number): string {
  const local = new Date(utcMs + offsetMin * 60_000);
  const ms = local.getUTCMilliseconds();
  const abs = Math.abs(offsetMin);
  return (
    `${pad(local.getUTCFullYear(), 4)}-${pad(local.getUTCMonth() + 1, 2)}-${pad(local.getUTCDate(), 2)}` +
    `T${pad(local.getUTCHours(), 2)}:${pad(local.getUTCMinutes(), 2)}:${pad(local.getUTCSeconds(), 2)}` +
    (ms === 0 ? '' : `.${pad(ms, 3)}`) +
    `${offsetMin < 0 ? '-' : '+'}${pad(Math.floor(abs / 60), 2)}:${pad(abs % 60, 2)}`
  );
}

/** The MACER `Instant` of an ISO 8601 time with an offset, in its JSON projection. */
export function instantOf(iso: string): { utcMs: string; offsetMin: string; text?: string } {
  const m = ISO.exec(iso);
  let utcMs = 0;
  let offsetMin = 0;
  if (m) {
    const [, y, mo, d, h, mi, s, frac, zone, sign, oh, om] = m;
    offsetMin = zone === 'Z' ? 0 : (sign === '-' ? -1 : 1) * (Number(oh) * 60 + Number(om ?? '0'));
    const ms = frac === undefined ? 0 : Number(frac.slice(0, 3).padEnd(3, '0'));
    utcMs =
      Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s ?? '0'), ms) -
      offsetMin * 60_000;
  }
  const rendered = renderInstant(utcMs, offsetMin);
  return {
    utcMs: String(utcMs),
    offsetMin: String(offsetMin),
    ...(m && rendered === iso ? {} : { text: iso }),
  };
}

/** The text a MACER `Instant` stands for: its kept text, or its rendering. */
export function textOfInstant(instant: {
  utcMs: string;
  offsetMin: string;
  text?: string;
}): string {
  return instant.text ?? renderInstant(Number(instant.utcMs), Number(instant.offsetMin));
}

interface TombstoneV1 {
  readonly targetId: string;
  readonly targetKind: string;
  readonly targetOccurredAt?: string;
}

interface TombstoneV2 {
  readonly v: 2;
  readonly target: {
    readonly role: string;
    readonly target: {
      readonly $: string;
      readonly id?: { readonly $: string; readonly text?: string };
    };
  };
  readonly targetKind: string;
  readonly targetOccurredAt?: { utcMs: string; offsetMin: string; text?: string };
}

/** Tombstone version 1 to 2, and back. */
export const TOMBSTONE_V2: MigrationPair = {
  kind: 'tombstone',
  to: 2,
  upgrade: (older) => {
    const { targetId, targetKind, targetOccurredAt } = older as unknown as TombstoneV1;
    return {
      v: 2,
      target: { role: 'retracts', target: { $: 'entry', id: { $: 'ulid', text: targetId } } },
      targetKind,
      ...(targetOccurredAt === undefined ? {} : { targetOccurredAt: instantOf(targetOccurredAt) }),
    } satisfies TombstoneV2 as unknown as Payload;
  },
  downgrade: (newer) => {
    const { target, targetKind, targetOccurredAt } = newer as unknown as TombstoneV2;
    const id = target.target.$ === 'entry' ? target.target.id : undefined;
    if (id?.$ !== 'ulid' || id.text === undefined) {
      throw new Error('a tombstone of a row named by its content hash has no version 1');
    }
    return {
      targetId: id.text,
      targetKind,
      ...(targetOccurredAt === undefined
        ? {}
        : { targetOccurredAt: textOfInstant(targetOccurredAt) }),
    };
  },
  loses: [
    'a tombstone of a row named by its content hash, which version 1 cannot name (its downgrade throws: no such row reaches a version 1 peer)',
  ],
};
