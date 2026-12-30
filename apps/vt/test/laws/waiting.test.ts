/**
 * What waits at a door survives a restart, and an arrival is acknowledged only once it is kept
 * (ADR-0010, amendment of 2026-12-28; laws C5, C6). A sender told `delivered` never offers the record again,
 * so a receiver that forgot it would lose it for good.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Rec } from '@cosys/meta';
import { expect } from 'vitest';

import { MemoryHub, NotKept } from '../../src/boxes/courier';
import { openSqliteMirror, openSqliteStorage } from '../../src/boxes/sqlite';
import { openWaiting, type WaitingBox } from '../../src/boxes/waiting';
import { sharedRegistry } from '../../src/concepts';
import { arrivalDoor } from '../../src/daemon/arrival';
import { Door } from '../../src/door';
import { sealVote } from '../../src/election/keys';
import { blockRecord, consentRecord } from '../../src/election/pool';
import type { BlockBody } from '../../src/election/count';
import { Directory, Signer } from '../../src/signing';
import { EID, GROUP, e } from '../support/election';
import { formed } from '../support/formed';
import { keeps } from '../support/law';

const directory = new Directory();
const v1 = new Signer('v1', 'person');
directory.add('v1', v1.key, 'person');
const block = v1.sign(
  blockRecord(
    EID,
    'chair',
    formed(
      ['v1', 'v2', 'v3'].map((voter) => ({ vote: sealVote(GROUP, EID, 'chair', 'asha'), voter })),
      'v1',
      22,
    ),
  ),
) as Rec<BlockBody>;
const consent = v1.sign(consentRecord(block, 'v1', 'v1', 22));
const at = { concepts: sharedRegistry(), directory };

keeps(
  'C6',
  'a record that waits at a door is still waiting after a restart, and then enters',
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vt-waiting-'));
    try {
      const path = join(dir, 'waiting.sqlite');
      const store = openSqliteStorage(':memory:');
      await store.box.append(e);

      const before = openWaiting(path);
      const first = new Door(store.box, at, undefined, before);
      expect(await first.arrive(consent)).toMatchObject({ pending: `${block.id} is not held yet` });
      before.close();

      // The next boot reads it back. Its block lets it in, and the box then holds nothing.
      const after = openWaiting(path);
      const second = new Door(store.box, at, undefined, after);
      expect(second.pending()).toHaveLength(1);
      expect(await second.arrive(block)).toBe('valid');
      expect((await store.box.log()).map((r) => r.id)).toContain(consent.id);
      expect(second.pending()).toHaveLength(0);
      after.close();
      const again = openWaiting(path);
      expect(again.load()).toEqual([]);
      again.close();

      // Pen only, as every table is: the box marks what stopped waiting and removes nothing.
      const raw = openSqliteMirror(path);
      expect(() => raw.exec('delete from waits')).toThrow();
      expect(() => raw.exec("update waits set event = 'done'")).toThrow();
      raw.close();
      store.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

keeps(
  'C6',
  'a record that could not be kept is not acknowledged, so its sender offers it again',
  async () => {
    let full = true;
    const kept: string[] = [];
    const box: WaitingBox = {
      load: () => [],
      keep: (text) => {
        if (full) throw new Error('disk full');
        kept.push(text);
      },
      done: () => {},
      close: () => {},
    };
    const store = openSqliteStorage(':memory:');
    // The officer's founding records are not needed: the election is held, the voter's key is known.
    await store.box.append(e);
    const door = new Door(store.box, at, undefined, box);
    const hub = new MemoryHub();
    hub.join('officerparty', async (r) => {
      try {
        await door.arrive(r);
      } catch (cause) {
        throw new NotKept('not kept', { cause });
      }
    });
    const voter = hub.join('voterparty01', () => {});
    expect(await voter.send('officerparty', consent)).toBe('unreachable');
    full = false;
    expect(await voter.send('officerparty', consent)).toBe('delivered');
    expect(kept).toEqual([JSON.stringify(consent)]);

    // The daemon's own door says so itself when its store fails.
    const failing = arrivalDoor(
      { ...store.box, log: () => Promise.reject(new Error('disk gone')) },
      sharedRegistry(),
    );
    await expect(failing(consent)).rejects.toBeInstanceOf(NotKept);
    store.close();
  },
);

keeps('C5', 'a record that waits for one other is checked again only once that one is held', async () => {
  const store = openSqliteStorage(':memory:');
  await store.box.append(e);
  let checks = 0;
  const shared = sharedRegistry();
  const concepts = Object.assign(Object.create(shared) as typeof shared, {
    refusal: (r: Rec) => {
      if (r.id === consent.id) checks++;
      return shared.refusal(r);
    },
  });
  const door = new Door(store.box, { concepts, directory });
  expect(await door.arrive(consent)).toMatchObject({ awaits: block.id });
  // Ten other blocks arrive: the consent waits for none of them.
  for (let i = 0; i < 10; i++) {
    const other = v1.sign(
      blockRecord(
        EID,
        'chair',
        formed(
          ['v1', `w${String(i)}`, `x${String(i)}`].map((voter) => ({
            vote: sealVote(GROUP, EID, 'chair', 'asha'),
            voter,
          })),
          'v1',
          22,
        ),
      ),
    );
    expect(await door.arrive(other)).toBe('valid');
  }
  expect(checks).toBe(1);
  expect(await door.arrive(block)).toBe('valid');
  expect(checks).toBe(2);
  expect((await store.box.log()).map((r) => r.id)).toContain(consent.id);
  store.close();
});
