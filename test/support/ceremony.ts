/**
 * A world through the start of the registration ceremony, for the law tests that read it (B4, A5):
 * a founded authority with its intake key, one proposed election, a voter's sealed registration
 * request and its device's association request, each published through the door.
 *
 * @module
 */

import { createHash } from 'node:crypto';

import { bytesToHex, signingPublicKey } from '@cosys/crypto';
import { PenLog, type Rec } from '@cosys/meta';

import { AUTHORITY, USER, key } from '../../src/concepts';
import { associationRequest, registrationRequest } from '../../src/election/ceremony';
import { publishEncryptionKey } from '../../src/election/intake';
import { cliTimeline, proposeElection } from '../../src/election/setup';
import { found, userIdOf } from '../../src/governance/found';
import type { Signed } from '../../src/signing';
import { World, type PartySpec } from '../../src/world';

export const hashed = (text: string): Uint8Array =>
  new Uint8Array(createHash('sha256').update(`vt-arrows-test/1:${text}`).digest());
export const VOTER_KEY = bytesToHex(signingPublicKey(hashed('voter')));
export const VOTER = userIdOf(VOTER_KEY);
const PARTIES: readonly PartySpec[] = [
  { name: 'o1', role: 'officer' },
  { name: VOTER, role: 'voter' },
];

/** A founded authority with its intake key and one proposed election, and a world that holds it. */
export async function setup() {
  const w = new World(PARTIES, undefined, (n) => hashed(n === VOTER ? 'voter' : n));
  const signed: Signed[] = [];
  const publish = async (author: string, r: Rec): Promise<void> => {
    await w.publish(author, r);
    await w.settle();
    signed.push(w.sign(author, r));
  };
  const founding = found({
    name: 'Arrows',
    authorityName: 'Arrows Authority',
    domain: 'authority.vt.invalid',
    adminName: 'vt officer',
    adminTitle: 'Chair',
    electionType: 'o',
    relays: ['/ip4/127.0.0.1/tcp/1/p2p/relay'],
    officer: { id: 'o1', key: w.directory.get('o1')?.key ?? '' },
    at: 1,
  });
  for (const r of founding.records) await publish('o1', r);
  const authority = founding.records.find((r) => r.concept === key(AUTHORITY)) as Rec;
  const user = founding.records.find(
    (r) => r.concept === key(USER) && (r.body as { id?: unknown }).id === 'o1',
  ) as Rec;
  const intake = publishEncryptionKey(PenLog.of(founding.records), 'o1', user, 'ab'.repeat(32), 2);
  await publish('o1', intake);
  const { timeline, votingStarts, date } = cliTimeline(1000, 90_000, 60_000);
  const proposal = proposeElection(
    'o1',
    authority.id,
    {
      authority: (authority.body as { id: string }).id,
      election: 'election-1000',
      title: 'Arrows 2027',
      type: 'o',
      date,
      revisionDeadline: votingStarts,
      ballotDeadline: votingStarts,
      keyholders: ['kh-a', 'kh-b'],
      threshold: 2,
      tags: [],
      instructions: '# Arrows 2027',
      timeline,
    },
    2,
  );
  await publish('o1', proposal);
  const request = registrationRequest(
    VOTER,
    proposal,
    {
      registrant: '5f0c8a52-3d1e-4b6a-9c2d-7e8f9a0b1c2d',
      key: VOTER_KEY,
      sealedTo: 'ab'.repeat(32),
      envelope: { epk: 'cd'.repeat(32), nonce: 'ef'.repeat(24), ct: '01'.repeat(40) },
    },
    3,
  );
  await publish(VOTER, request);
  const device = associationRequest(request, '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d', VOTER_KEY, 3);
  await publish(VOTER, device);
  return { w, publish, signed, request, device };
}
