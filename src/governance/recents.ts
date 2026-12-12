/**
 * The networks a peer knows, most recent first: what `readback` shows as `recentCount` and
 * `recent0`, and what `network`, `admin` and `authority-id` accept (plan 2.1). Upstream keeps the
 * list in the peer's local storage. vt keeps the events that order it in an append-only file of
 * JSON lines, `recents.log` in the peer's directory: local working state (ADR-0001 §4), never
 * replicated, never rewritten. The list is a fold of the events, in upstream's order:
 *
 * - a founding adds its network at the end, then opens it;
 * - opening a network moves it to the front, adding it if it was not there;
 * - a boot that knows its officer opens every listed network in turn, so the list comes back
 *   reversed;
 * - forgetting empties it.
 *
 * @module
 */

import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export type RecentEvent =
  | { readonly add: string }
  | { readonly open: string }
  | { readonly boot: true }
  | { readonly forget: true };

const front = (list: readonly string[], hash: string): string[] => [
  hash,
  ...list.filter((h) => h !== hash),
];

/** The recent list after these events. */
export function recentsOf(events: readonly RecentEvent[]): string[] {
  let list: string[] = [];
  for (const e of events) {
    if ('add' in e) list = [...list, e.add];
    else if ('open' in e) list = front(list, e.open);
    else if ('forget' in e) list = [];
    else for (const h of [...new Set(list)]) list = front(list, h);
  }
  return list;
}

const isEvent = (x: unknown): x is RecentEvent =>
  typeof x === 'object' &&
  x !== null &&
  ((typeof (x as { add?: unknown }).add === 'string' && Object.keys(x).length === 1) ||
    (typeof (x as { open?: unknown }).open === 'string' && Object.keys(x).length === 1) ||
    ((x as { boot?: unknown }).boot === true && Object.keys(x).length === 1) ||
    ((x as { forget?: unknown }).forget === true && Object.keys(x).length === 1));

export class Recents {
  private readonly path: string;
  private events: RecentEvent[];

  constructor(peerDir: string) {
    this.path = join(peerDir, 'recents.log');
    let text = '';
    try {
      text = readFileSync(this.path, 'utf8');
    } catch {
      // no networks yet
    }
    this.events = [];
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

  private take(e: RecentEvent): void {
    appendFileSync(this.path, `${JSON.stringify(e)}\n`, { mode: 0o600 });
    this.events.push(e);
  }

  /** The network hashes, most recent first. */
  list(): string[] {
    return recentsOf(this.events);
  }

  /** A network this peer founded: added, then opened. */
  founded(hash: string): void {
    this.take({ add: hash });
    this.take({ open: hash });
  }

  opened(hash: string): void {
    this.take({ open: hash });
  }

  /** The person cleared the list (voter `forget-networks`); a network the peer holds stays held. */
  forget(): void {
    this.take({ forget: true });
  }

  /** A boot that knows its officer reopens every listed network. */
  booted(): void {
    if (this.list().length > 0) this.take({ boot: true });
  }
}
