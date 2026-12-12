/**
 * The voter's registration attempt (upstream's `voterAttemptStore` and `lastAttemptStore`, read at
 * a8b3835): which registrant and association request this device staged, for which election and
 * network, and how far. Local working state (ADR-0001 §4), never replicated: an append-only file of
 * JSON lines, `attempts.log` in the peer's directory, whose fold is the attempt.
 *
 * - `begin` starts an attempt: `register` staged its registration request;
 * - `associated` says the association request is staged too;
 * - `clear` ends the current attempt (refused, so a later `register` starts again). The last
 *   attempt stays readable, as upstream's last-attempt record does, for `read-decision`.
 *
 * @module
 */

import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface Attempt {
  readonly network: string;
  readonly election: string;
  readonly registrant: string;
  readonly association: string;
  /** The voter's signing key: the identity and, in vt, the device key. */
  readonly identity: string;
  /** The ids of the records it staged. */
  readonly request: string;
  readonly associationRecord?: string;
}

export interface Staged extends Attempt {
  readonly associationStaged: boolean;
}

type Event =
  | { readonly begin: Attempt }
  | { readonly associated: string; readonly record: string }
  | { readonly clear: string };

const isEvent = (x: unknown): x is Event =>
  typeof x === 'object' &&
  x !== null &&
  (('begin' in x && typeof (x as { begin: unknown }).begin === 'object') ||
    typeof (x as { associated?: unknown }).associated === 'string' ||
    typeof (x as { clear?: unknown }).clear === 'string');

export class Attempts {
  private readonly path: string;
  private readonly events: Event[] = [];

  constructor(peerDir: string) {
    this.path = join(peerDir, 'attempts.log');
    let text = '';
    try {
      text = readFileSync(this.path, 'utf8');
    } catch {
      // no attempt yet
    }
    for (const line of text.split('\n')) {
      if (line === '') continue;
      try {
        const e: unknown = JSON.parse(line);
        if (isEvent(e)) this.events.push(e);
      } catch {
        // a torn last line from a crash: the events before it stand
      }
    }
  }

  private take(e: Event): void {
    appendFileSync(this.path, `${JSON.stringify(e)}\n`, { mode: 0o600 });
    this.events.push(e);
  }

  /** The last attempt begun, cleared or not, with how far it got. */
  last(): Staged | null {
    let a: Staged | null = null;
    for (const e of this.events) {
      if ('begin' in e) a = { ...e.begin, associationStaged: false };
      else if ('associated' in e && a !== null && a.registrant === e.associated) {
        const before: Staged = a;
        a = { ...before, associationStaged: true, associationRecord: e.record };
      }
    }
    return a;
  }

  /** The attempt in progress: the last one, unless it was cleared. */
  current(): Staged | null {
    const a = this.last();
    if (!a) return null;
    const cleared = this.events.some((e) => 'clear' in e && e.clear === a.registrant);
    return cleared ? null : a;
  }

  begin(a: Attempt): void {
    this.take({ begin: a });
  }

  associated(registrant: string, record: string): void {
    this.take({ associated: registrant, record });
  }

  clear(registrant: string): void {
    this.take({ clear: registrant });
  }
}
