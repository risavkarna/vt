/**
 * The courier box (ADR-0010 §1): moves records between parties. Directly when the receiver is
 * reachable (iroh on the default stack), by mailbox when it is not (CouchDB on k3s by default).
 * A mailbox entry is transport, not a fact: it is removed when it is collected, and the receiver's
 * storage box keeps the record.
 *
 * @module
 */

import type { Rec } from '@cosys/meta';

/** How a send went. */
export type Sent = 'direct' | 'deposited';

export interface CourierBox {
  readonly party: string;
  /** Sends a record to a party: direct when it is reachable, otherwise into its mailbox. */
  send(to: string, r: Rec): Promise<Sent>;
  /** Records delivered directly since the last call, then what the mailbox held; both are emptied. */
  collect(): Promise<readonly Rec[]>;
  /** Whether a party can be reached directly now. */
  reachable(party: string): Promise<boolean>;
}
