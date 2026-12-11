/**
 * What the CouchDB mailboxes keep to beyond the courier suite: database names, and the server's
 * credentials never reaching an error.
 */

import { describe, expect, test } from 'vitest';

import { CouchMailboxes, PREFIX, mailboxDb } from '../../src/boxes/couch-mailbox';
import { startCouchDouble } from '../support/couch-double';

describe('CouchDB mailboxes', () => {
  test('every party maps to its own legal database name', () => {
    const a = mailboxDb('partyAAAA0001');
    expect(a).toMatch(/^vt_mbox_[0-9a-f]{40}$/);
    expect(a.startsWith(PREFIX)).toBe(true);
    expect(mailboxDb('partyAAAA0002')).not.toBe(a);
  });

  test('the same record deposited twice is kept once', async () => {
    const couch = await startCouchDouble();
    try {
      const store = new CouchMailboxes(couch.url);
      expect(await store.deposit('partyBBBB0002', '{"x":1}')).toBe('deposited');
      expect(await store.deposit('partyBBBB0002', '{"x":1}')).toBe('deposited');
      expect(await store.collect('partyBBBB0002')).toEqual(['{"x":1}']);
      expect(await store.collect('partyBBBB0002')).toEqual([]);
    } finally {
      await couch.stop();
    }
  });

  test('neither a refused login nor an unreachable server shows the password', async () => {
    const couch = await startCouchDouble('vt', 'secret');
    const wrong = couch.url.replace('secret', 'hunter2pass');
    const said: string[] = [];
    try {
      await new CouchMailboxes(wrong).deposit('partyBBBB0002', '{}');
    } catch (e) {
      said.push(String(e));
    }
    await couch.stop();
    try {
      await new CouchMailboxes(couch.url).collect('partyBBBB0002');
    } catch (e) {
      said.push(String(e));
    }
    expect(said).toHaveLength(2);
    for (const s of said) {
      expect(s).not.toContain('hunter2pass');
      expect(s).not.toContain('secret');
    }
  });
});
