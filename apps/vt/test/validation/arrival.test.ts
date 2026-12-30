/**
 * Plan task 1.3, validation on arrival: laws C5 and H4. Since plan 2.1 the flow founds its network
 * first, so the founding concepts' validators are on the path too.
 *
 * C5: for every replicated record, validation runs before it enters any view. H4: never a
 * replicated record in a view without validation. The raw replication path is an outsider on the
 * courier, which hands a party records directly, past every writer's own check: the records of a
 * whole election, key ceremony included (with a complaint about a forged share), in a seeded random order, among copies altered eight ways.
 * The law: every valid record ends in the view, no altered one does, and every record the view holds
 * validates against it, whatever the order.
 */

import { createHash } from 'node:crypto';

import { bytesToHex, sealTo, signingPublicKey } from '@cosys/crypto';
import { PenLog, gen, mulberry32, type Gen, type Rec } from '@cosys/meta';
import { expect, test } from 'vitest';

import { memoryStorage, type StorageBox } from '../../src/boxes/storage';
import { watched } from '../../src/boxes/watched';
import {
  ADMIN,
  AUTHORITY,
  DKG_COMMITMENT,
  DKG_SHARE,
  ELECTION_TALLY,
  REGISTRATION_REQUEST,
  USER,
  key,
  sharedRegistry,
} from '../../src/concepts';
import { Door } from '../../src/door';
import { CONCEPTS_FOR, arrivalDoor } from '../../src/daemon/arrival';
import {
  answer,
  associationRequest,
  challenge,
  decideAssociation,
  decideRequest,
  registrationRequest,
} from '../../src/election/ceremony';
import { cosignCertification, proposeCertification } from '../../src/election/certify';
import { anchor, signResult } from '../../src/election/count';
import { createElection, type ElectionBody } from '../../src/election/election';
import { SHARE_INFO, type CommitmentBody, type ShareBody } from '../../src/election/keys';
import { decide, requestRegistration, signRoll } from '../../src/election/registration';
import { submitBallot } from '../../src/election/ballots';
import { publishEncryptionKey, reviseIntakePolicy } from '../../src/election/intake';
import { addDisclosure, retract, setAttestation } from '../../src/election/policy';
import { cliTimeline, defaultQuestions, proposeElection } from '../../src/election/setup';
import {
  associate,
  enactRegistrant,
  lifecycle,
  registrantPublic,
} from '../../src/election/registrant';
import {
  NOT_APPROVED,
  decideReassociation,
  reassociationRequest,
} from '../../src/election/reassociation';
import type { BlockBody } from '../../src/election/count';
import { consentRecord } from '../../src/election/pool';
import { declareWitness, stamp, stampBlock } from '../../src/election/witness';
import {
  RAD,
  cancellationRecord,
  cosignRecord,
  currentAdmin,
  effectiveAtOf,
  promotionRecords,
  proposeRecords,
  type Policy,
} from '../../src/governance/admin';
import { ALL_SCOPES, found, userIdOf } from '../../src/governance/found';
import { deviceRecord, peerRecord, removalRecord } from '../../src/governance/authority-config';
import { revocationRecord } from '../../src/governance/pairing';
import {
  answerRecord,
  authorityInvitationRecord,
  invitationRecord,
  inviteKeyPair,
  resendRecord,
  withdrawalRecord,
} from '../../src/governance/invite';
import { idOf, record, sha256 } from '../../src/records';
import { Signer, type Signed } from '../../src/signing';
import { VALIDATED, validate } from '../../src/validation';
import { World, addressOf, type PartySpec } from '../../src/world';
import { forAllAsync, keeps } from '../support/law';

const E: ElectionBody = {
  title: 'Arrivals 2027',
  officers: ['o1', 'o2'],
  officerNeed: 2,
  tsas: ['t1'],
  tsaNeed: 1,
  keyholders: ['k1', 'k2', 'k3'],
  keyholderNeed: 2,
  ballots: [{ id: 'chair', options: ['asha', 'bimal'] }],
  registrationEnds: 10,
  draftsClose: 20,
  castingOpens: 21,
  castingCloses: 30,
};
const hashed = (text: string): Uint8Array =>
  new Uint8Array(createHash('sha256').update(`vt-arrival-test/1:${text}`).digest());
/** A voter of the registration ceremony: named, as every user is, by its key's user id. */
const CEREMONY_KEY = bytesToHex(signingPublicKey(hashed('ceremony voter')));
const CEREMONY_VOTER = userIdOf(CEREMONY_KEY);
const PARTIES: readonly PartySpec[] = [
  { name: 'o1', role: 'officer' },
  { name: 'o2', role: 'officer' },
  { name: 'v1', role: 'voter' },
  { name: 'v2', role: 'voter' },
  { name: 'v3', role: 'voter' },
  { name: CEREMONY_VOTER, role: 'voter' },
  { name: 't1', role: 'tsa' },
  { name: 'k1', role: 'keyholder' },
  { name: 'k2', role: 'keyholder' },
  { name: 'k3', role: 'keyholder' },
];
const VOTERS = ['v1', 'v2', 'v3'];

/** Each party's key, from its name, so every world here holds the same directory. */
const secretOf = (name: string): Uint8Array =>
  name === CEREMONY_VOTER ? hashed('ceremony voter') : hashed(name);
/** The key `o1` invites `o2` with, the same in every world. */
const invite = (): ReturnType<typeof inviteKeyPair> => inviteKeyPair(secretOf('invitation'));
/** The key `o1` invites another authority with. */
const authorityInvite = (): ReturnType<typeof inviteKeyPair> =>
  inviteKeyPair(secretOf('authority invitation'));
/** A record signed by its author: a party of the world, or the holder of an invitation key. */
const signAs = (w: World, author: string, r: Rec): Signed =>
  author === invite().signer.name
    ? invite().signer.sign(r)
    : author === authorityInvite().signer.name
      ? authorityInvite().signer.sign(r)
      : w.sign(author, r);
const world = (): World => {
  const w = new World(PARTIES, undefined, secretOf);
  for (const { inviteKey, signer } of [invite(), authorityInvite()])
    w.directory.add(signer.name, inviteKey, 'person');
  return w;
};

const policies = (rad: number): Policy[] =>
  ALL_SCOPES.map((policy) => ({ policy, threshold: policy === RAD ? rad : 1 }));

/**
 * Every record of a founding, one election and two administration changes as vt's own flow writes
 * them, each signed by its author. `o2` accepts `o1`'s invitation, a second invitation is resent
 * and withdrawn, and the first change adds
 * `o2` as a second `rad` officer with a `rad` threshold of two, so the second, proposed by `o1`, needs `o2`'s cosign before it is
 * written; `o1` then cancels it before it takes effect.
 */
async function election(): Promise<Signed[]> {
  const w = world();
  const order: string[] = [];
  const publish = async (author: string, r: Rec): Promise<void> => {
    await w.publish(author, r);
    await w.settle();
    order.push(r.id);
  };
  const publishSigned = async (from: string, r: Signed): Promise<void> => {
    await w.publishSigned(from, r);
    await w.settle();
    order.push(r.id);
  };
  const founding = found({
    name: 'Arrivals',
    authorityName: 'Arrivals Authority',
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
  // Its intake: a bridge URL in two revisions, and the officer's encryption key.
  const authorityId = (authority.body as { id: string }).id;
  let intakeLog = PenLog.of(founding.records);
  for (const url of ['https://bridge.example/api', 'https://b2.example/x']) {
    const p = reviseIntakePolicy(
      'o1',
      intakeLog,
      authorityId,
      { restBridgeUrl: url, reassociationMode: 'manual' },
      2,
    );
    await publish('o1', p);
    intakeLog = intakeLog.append(p);
  }
  const userRecord = founding.records.find(
    (r) => r.concept === key(USER) && (r.body as { id?: unknown }).id === 'o1',
  ) as Rec;
  const intakeKey = publishEncryptionKey(intakeLog, 'o1', userRecord, 'ab'.repeat(32), 2);
  await publish('o1', intakeKey);
  const { timeline, votingStarts, date } = cliTimeline(1000, 90_000, 60_000);
  const electionProposal = proposeElection(
    'o1',
    authority.id,
    {
      authority: (authority.body as { id: string }).id,
      election: 'election-1000',
      title: 'Arrivals 2027',
      type: 'o',
      date,
      revisionDeadline: votingStarts,
      ballotDeadline: votingStarts,
      keyholders: ['kh-a', 'kh-b'],
      threshold: 2,
      tags: [],
      instructions: '# Arrivals 2027',
      timeline,
    },
    2,
  );
  await publish('o1', electionProposal);
  const questions = defaultQuestions('o1', electionProposal, 2);
  for (const q of questions) await publish('o1', q);
  // The TSA the officer's peer declares for its election (X3).
  const witness = bytesToHex(signingPublicKey(hashed('officer witness')));
  await publish(
    'o1',
    declareWitness(
      'o1',
      electionProposal,
      { election: 'election-1000', tsa: userIdOf(witness), key: witness },
      2,
    ),
  );
  // Its registration policy, changed as the officer's verbs change it: a question retracted, a
  // disclosure, and an attestation requirement superseded.
  await publish('o1', retract('o1', questions[2] as Rec, 3));
  await publish('o1', addDisclosure('o1', electionProposal, 'district', 'everyone', 3));
  const attests = setAttestation('o1', electionProposal, false, undefined, 3);
  await publish('o1', attests);
  await publish('o1', setAttestation('o1', electionProposal, true, attests, 4));
  await publish(
    'o1',
    submitBallot(
      'o1',
      electionProposal,
      {
        election: 'election-1000',
        ballot: 'chair',
        description: 'Chair',
        districts: [],
        questions: [
          {
            code: 'chair',
            title: 'Chair',
            instructions: '',
            options: [
              { code: 'asha', title: 'Asha' },
              { code: 'bimal', title: 'Bimal' },
            ],
            sequence: 0,
          },
        ],
        submitterSigned: false,
      },
      3,
    ),
  );
  // A voter's sealed registration request to the proposed election, and its device's association.
  const ceremonyRequest = registrationRequest(
    CEREMONY_VOTER,
    electionProposal,
    {
      registrant: '5f0c8a52-3d1e-4b6a-9c2d-7e8f9a0b1c2d',
      key: CEREMONY_KEY,
      sealedTo: 'ab'.repeat(32),
      envelope: { epk: 'cd'.repeat(32), nonce: 'ef'.repeat(24), ct: '01'.repeat(40) },
    },
    3,
  );
  await publish(CEREMONY_VOTER, ceremonyRequest);
  const device = associationRequest(
    ceremonyRequest,
    '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d',
    CEREMONY_KEY,
    3,
  );
  await publish(CEREMONY_VOTER, device);
  // The officer approves, challenges the device, the device answers, and the officer refuses it.
  const approval = decideRequest(
    'o1',
    ceremonyRequest,
    { outcome: 'a', checklist: ['id'], reasonDigest: '' },
    3,
  );
  await publish('o1', approval);
  // The approval enacts the registrant and its public tier; a lifecycle action supersedes it.
  const tiers = {
    public: { firstName: 'Asha', lastName: 'Rai' },
    privateDetails: [],
    selectiveDetails: [],
  };
  const registered = enactRegistrant('o1', ceremonyRequest, approval, 3, tiers);
  await publish('o1', registered);
  await publish('o1', registrantPublic('o1', registered, tiers.public, 3));
  await publish(
    'o1',
    lifecycle('o1', registered, { status: 's', expiration: registered.body.expiration }, 4),
  );
  const step = decideAssociation('o1', device, { status: 'c', refusal: '' }, 3);
  await publish('o1', step);
  const posed = challenge('o1', step, '9a'.repeat(32), 3);
  await publish('o1', posed);
  await publish(CEREMONY_VOTER, answer(CEREMONY_VOTER, posed, 3));
  // An officer removes the challenge.
  await publish('o1', retract('o1', posed, 4));
  await publish(
    'o1',
    decideAssociation('o1', device, { status: 'r', refusal: 'token-attestation-refused' }, 4),
  );
  // A device that passed is associated, and an officer removes the association.
  const accepted = decideAssociation('o1', device, { status: 'a', refusal: '' }, 4);
  await publish('o1', accepted);
  const associated = associate('o1', device, accepted, 4);
  await publish('o1', associated);
  // The voter's device asks for its registration again; the officer resolves it, challenges the
  // device, accepts the answer, and the new association supersedes the old one.
  const again = reassociationRequest(
    CEREMONY_VOTER,
    intakeKey,
    {
      authority: authorityId,
      request: '7c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f',
      deviceKey: CEREMONY_KEY,
      key: CEREMONY_KEY,
      sealedTo: 'ab'.repeat(32),
      envelope: { epk: 'cd'.repeat(32), nonce: 'ef'.repeat(24), ct: '02'.repeat(40) },
    },
    4,
  );
  await publish(CEREMONY_VOTER, again);
  const resolved = decideReassociation(
    'o1',
    again,
    { status: 'c', refusal: '', registrant: registered.body.registrant },
    4,
  );
  await publish('o1', resolved);
  const posedAgain = challenge('o1', resolved as unknown as typeof step, '8b'.repeat(32), 4);
  await publish('o1', posedAgain);
  await publish(CEREMONY_VOTER, answer(CEREMONY_VOTER, posedAgain, 4));
  const acceptedAgain = decideReassociation(
    'o1',
    again,
    { status: 'a', refusal: '', registrant: registered.body.registrant },
    4,
  );
  await publish('o1', acceptedAgain);
  const reassociated = associate(
    'o1',
    again,
    acceptedAgain as unknown as typeof accepted,
    4,
    registered.body.registrant,
    [associated],
  );
  await publish('o1', reassociated);
  await publish(
    'o1',
    decideReassociation('o1', again, { status: 'r', refusal: NOT_APPROVED, registrant: '' }, 5),
  );
  await publish('o1', retract('o1', reassociated, 5));
  await publish('o1', retract('o1', associated, 5));
  const e = createElection('o1', 1, E);
  const id = e.id;
  await publish('o1', e);
  const requests = VOTERS.map((v) => requestRegistration(v, id, 2));
  for (const q of requests) await publish(q.author, q);
  for (const q of requests) for (const o of ['o1', 'o2']) await publish(o, decide(o, E, q, 'a', 3));
  for (const o of ['o1', 'o2']) await publish(o, signRoll(o, E, id, await w.log(o), 11));
  // k1 deals k2 a share that does not check, so k2 complains, k1 is left out and k2, k3 start again.
  const forge = async (r: Rec): Promise<Rec> => {
    const b = r.body as ShareBody;
    if (r.concept !== key(DKG_SHARE) || r.author !== 'k1' || b.to !== 'k2' || b.attempt !== 1)
      return r;
    const theirs = (await w.log('k1'))
      .records()
      .find(
        (c) =>
          c.concept === key(DKG_COMMITMENT) && c.author === 'k2' && c.entity.includes('/dkg/1/'),
      ) as Rec<CommitmentBody>;
    const box = sealTo(
      theirs.body.transportKey,
      new TextEncoder().encode('01'.repeat(32)),
      SHARE_INFO,
    );
    const { concept, author, stamp: at, entity } = r;
    return record<ShareBody>({ concept, author, stamp: at, entity, body: { ...b, box } });
  };
  for (let round = 0; round < 16; round++)
    for (const k of E.keyholders)
      for (const r of w.keyholder(k, E, id).step(await w.log(k), 12))
        await publish(k, await forge(r));
  await publish('t1', stamp('t1', id, 'drafts_close', 20));
  await publish('t1', stamp('t1', id, 'polls_closed', 30));
  const block = record({
    concept: 'vote_block@1',
    author: 'v1',
    stamp: 30,
    entity: `${id}/chair/block`,
    body: { election: id, ballot: 'chair', votes: ['s1', 's2', 's3'], voters: VOTERS },
  });
  await publish('v1', block);
  // Each voter's consent that its vote is in the block.
  for (const v of VOTERS) await publish(v, consentRecord(block as Rec<BlockBody>, v, v, 30));
  await publish('t1', stampBlock('t1', block.id, 30));
  for (const k of ['k2', 'k3']) await publish(k, w.keyholder(k, E, id).release(await w.log(k), 31));
  const tally = {
    counts: { chair: { asha: 1, bimal: 2 } },
    blocks: [block.id],
    disputed: [],
    excluded: [],
  };
  const sealed = signResult('o1', E, id, tally, 32);
  await publish('o1', sealed);
  const proposal = proposeCertification(
    'o1',
    E,
    id,
    sealed.body.root,
    'positive',
    'As counted.',
    32,
  );
  await publish('o1', proposal);
  await publish('o2', cosignCertification('o2', E, proposal, 32));
  await publish('o1', anchor('o1', id, await w.log('o1'), 'test', 33));

  // `o2` joins the network and accepts `o1`'s invitation, then two administration changes, each
  // made the full delay ahead.
  await publish(
    'o2',
    record({
      concept: key(USER),
      author: 'o2',
      stamp: 34,
      entity: `network/${founding.networkId}/user/o2`,
      body: { id: 'o2', name: 'Second officer', network: founding.networkId },
    }),
  );
  const key2 = invite();
  const invitation = invitationRecord({
    authority,
    name: 'Second officer',
    title: 'Clerk',
    scopes: [RAD, 'rn'],
    inviteKey: key2.inviteKey,
    by: 'o1',
    at: 34,
  });
  await publish('o1', invitation);
  await publishSigned('o2', key2.signer.sign(answerRecord(invitation, 'o2', 34)));
  // A second invitation, resent and then withdrawn unanswered.
  const unanswered = invitationRecord({
    authority,
    name: 'Third officer',
    title: 'Clerk',
    scopes: ['rn'],
    inviteKey: inviteKeyPair(secretOf('withdrawn invitation')).inviteKey,
    by: 'o1',
    at: 34,
  });
  await publish('o1', unanswered);
  const resent = resendRecord(unanswered, 'o1', 35);
  await publish('o1', resent);
  await publish('o1', withdrawalRecord(resent, 'o1', 36));
  // An authority invitation, accepted; an authority peer listed and removed; a polling device.
  const key3 = authorityInvite();
  const toAuthority = authorityInvitationRecord({
    authority,
    name: 'Hill Town',
    inviteKey: key3.inviteKey,
    by: 'o1',
    at: 36,
  });
  await publish('o1', toAuthority);
  await publishSigned('o2', key3.signer.sign(answerRecord(toAuthority, undefined, 36, true)));
  const listed = peerRecord(authority, '12D3KooWArrivalsAuthorityPeer01', 'o1', 36);
  await publish('o1', listed);
  await publish('o1', removalRecord(listed, 'o1', 36));
  await publish('o1', deviceRecord(authority, 'c'.repeat(64), 'Ward 4 desk', 'o1', 36));
  // A dashboard pairing revoked.
  await publish('o1', revocationRecord('o1', 'PairingNonce0001', founding.networkId, 36));
  const roster = [
    { proposedName: 'vt officer', user: 'o1', title: 'Chair', scopes: [...ALL_SCOPES].sort() },
    { proposedName: 'Second officer', user: 'o2', title: 'Clerk', scopes: [RAD, 'rn'] },
  ];
  const change = async (
    at: number,
    by: string,
    thresholds: readonly Policy[],
    cosigner?: string,
  ) => {
    const current = currentAdmin((await w.log(by)).records(), founding.authorityId, at)!;
    const { proposal, session } = proposeRecords({
      authority,
      current,
      roster,
      thresholds,
      effectiveAt: effectiveAtOf(at),
      by,
      at,
    });
    await publish(by, proposal);
    await publish(by, session);
    if (cosigner !== undefined) await publish(cosigner, cosignRecord(session, cosigner, at + 1));
    for (const r of promotionRecords(authority, proposal, session, by, at + 2))
      await publish(by, r);
    return proposal;
  };
  const first = await change(35, 'o1', policies(2));
  const next = toSecondAfter(Number((first.body as { effectiveAt: number }).effectiveAt));
  const second = await change(next, 'o1', policies(1), 'o2');
  const enacted = (await w.log('o1'))
    .records()
    .find(
      (r) =>
        r.concept === key(ADMIN) &&
        (r.body as { effectiveAt: number }).effectiveAt ===
          (second.body as { effectiveAt: number }).effectiveAt,
    )!;
  await publish('o1', cancellationRecord(enacted, 'o1', next + 3));
  // In the order they were written, so each names only records before it.
  const log = await w.log('o1');
  return order.map((id) => log.get(id) as Signed);
}

/** A time inside the second after `t`, once a change that takes effect at `t` is current. */
const toSecondAfter = (t: number): number => t + 1000;

type Change =
  | 'tamper'
  | 'rehash'
  | 'unsigned'
  | 'stranger'
  | 'other-party'
  | 'impostor'
  | 'extra-field'
  | 'undeclared'
  | 'unvalidated'
  | 'dangling';
const CHANGES: readonly Change[] = [
  'tamper',
  'rehash',
  'unsigned',
  'stranger',
  'other-party',
  'impostor',
  'extra-field',
  'undeclared',
  'unvalidated',
  'dangling',
];

/** A copy of a valid record that no door may let into a view. */
function altered(w: World, r: Signed, change: Change): Rec {
  const { sig, ...bare } = r;
  const body = r.body as Record<string, unknown>;
  const reid = (x: Omit<Rec, 'id'>): Rec => {
    const { concept, author, stamp: at, entity, refs, body: b } = x;
    const content = { concept, author, stamp: at, entity, refs, body: b };
    return { ...content, id: idOf(content) };
  };
  const tampered = { ...r, body: { ...body, tampered: true } };
  switch (change) {
    case 'tamper':
      return tampered;
    case 'rehash':
      return { ...reid({ ...bare, body: { ...body, tampered: true } }), sig } as Rec;
    case 'unsigned':
      return bare;
    case 'stranger':
      return new Signer(r.author, 'person', new Uint8Array(32).fill(97)).sign(bare);
    case 'other-party': {
      // The same fact claimed by another party, signed by that party. Any party may found an
      // authority, so an authority is tampered with instead.
      if (r.concept === key(AUTHORITY)) return tampered;
      const other = r.author === 'v2' ? 't1' : 'v2';
      return w.sign(other, reid({ ...bare, author: other }));
    }
    case 'impostor': {
      // As 'other-party', by a party of another role, with the entity naming it as the author does.
      // Any party may ask to register, so a request falls back to 'other-party'.
      if (r.concept === key(REGISTRATION_REQUEST) || r.concept === key(AUTHORITY))
        return altered(w, r, 'other-party');
      const other = r.author.startsWith('k') ? 'o2' : 'k3';
      const entity = r.entity
        .split('/')
        .map((s) => (s === r.author ? other : s))
        .join('/');
      return w.sign(other, reid({ ...bare, author: other, entity }));
    }
    case 'extra-field':
      // A field the concept does not name, signed by the author.
      return signAs(w, r.author, reid({ ...bare, body: { ...body, note: 'more' } }));
    case 'undeclared':
      return signAs(w, r.author, reid({ ...bare, concept: 'vote@1' }));
    case 'unvalidated':
      // A declared concept no engine validates yet.
      return signAs(w, r.author, reid({ ...bare, concept: key(ELECTION_TALLY), refs: [] }));
    case 'dangling':
      // Names an election no store holds; a record that names none is tampered with instead.
      return 'election' in body
        ? signAs(w, r.author, reid({ ...bare, body: { ...body, election: sha256('nowhere') } }))
        : tampered;
  }
}

type Delivery = (
  { readonly valid: number } | { readonly alter: number; readonly change: Change }
) & { readonly settle: boolean };

/** Every valid record once, in a random order, among altered copies, to a random party. */
const deliveries =
  (n: number): Gen<{ readonly to: string; readonly order: readonly Delivery[] }> =>
  (rand) => {
    const settle = (): boolean => rand() < 0.4;
    const order: Delivery[] = Array.from({ length: n }, (_, i) => ({ valid: i, settle: settle() }));
    const extra = gen.int(5, 20)(rand);
    for (let i = 0; i < extra; i++)
      order.push({
        alter: gen.int(0, n - 1)(rand),
        change: gen.pick(CHANGES)(rand),
        settle: settle(),
      });
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [order[i], order[j]] = [order[j] as Delivery, order[i] as Delivery];
    }
    return { to: gen.pick(['o2', 'v2', 't1', 'k3'])(rand), order };
  };

const json = (x: unknown): string => JSON.stringify(x);

keeps(
  'C5',
  'validation runs before any replicated record enters a view, in any order',
  async () => {
    const valid = await election();
    // The election reaches every concept an engine validates, so each validator is on the path.
    expect(new Set(valid.map((r) => r.concept))).toEqual(new Set(VALIDATED));
    await forAllAsync(
      'C5: arrivals',
      deliveries(valid.length),
      async ({ to, order }) => {
        const w = world();
        const outsider = w.hub.join('outsider01', () => {});
        for (const d of order) {
          const r =
            'valid' in d
              ? (valid[d.valid] as Signed)
              : altered(w, valid[d.alter] as Signed, d.change);
          await outsider.send(addressOf(to), r);
          if (d.settle) await w.settle();
        }
        await w.settle();
        const view = await w.log(to);
        const good = new Map(valid.map((r) => [r.id, json(r)]));
        // Every valid record is in the view, and nothing else.
        if (view.records().length !== good.size) return false;
        if (!view.records().every((r) => good.get(r.id) === json(r))) return false;
        // Each was validated: it validates against the view it is in.
        const at = { concepts: sharedRegistry(), directory: w.directory };
        if (!view.records().every((r) => validate(r, view, at) === 'valid')) return false;
        // What still waits is only what was altered.
        return w
          .party(to)
          .door.pending()
          .every((r) => good.get(r.id) !== json(r));
      },
      { seed: 8, runs: 30 },
    );
  },
);

keeps('H4', 'no altered record is in any view, whichever way it was altered', async () => {
  const valid = await election();
  for (const change of CHANGES) {
    const w = world();
    const copies = valid.map((r) => altered(w, r, change));
    // Each change makes a record no holder of the whole election may take.
    const whole = PenLog.of(valid);
    const at = { concepts: sharedRegistry(), directory: w.directory };
    for (const x of copies)
      expect(validate(x, whole, at), `${change} ${x.concept}`).not.toBe('valid');
    const outsider = w.hub.join('outsider01', () => {});
    // The altered copies first, so nothing valid is held under their ids yet.
    for (const x of copies) await outsider.send(addressOf('o2'), x);
    await w.settle();
    expect((await w.log('o2')).records(), change).toEqual([]);
    // Then the valid ones: each is admitted, and nothing altered came with it.
    for (const r of valid) await outsider.send(addressOf('o2'), r);
    await w.settle();
    const held = valid.map(json).sort();
    expect((await w.log('o2')).records().map(json).sort(), change).toEqual(held);
    // The altered copies again, with the whole election held: each is refused and set aside with
    // its reason, or (naming what no store holds) waits, and the view does not change.
    const door = w.party('o2').door;
    for (const x of copies) {
      const before = (await door.store.quarantined()).length;
      const v = await door.arrive(x);
      expect(v, `${change} ${x.concept}`).not.toBe('valid');
      const set = (await door.store.quarantined()).length - before;
      expect(set, `${change} ${x.concept}`).toBe(typeof v === 'object' && 'pending' in v ? 0 : 1);
    }
    expect((await w.log('o2')).records().map(json).sort(), change).toEqual(held);
  }
});

keeps('C5', 'records that arrive at once are each validated, as if one at a time', async () => {
  const valid = await election();
  const w = world();
  const at = { concepts: sharedRegistry(), directory: w.directory };
  // The first k records of the flow name only records before them. Mostly a few, so that a record
  // whose election comes in the same batch is often the last to arrive.
  const batch: Gen<{
    readonly k: number;
    readonly order: readonly Rec[];
    readonly seed: number;
  }> = (rand) => {
    const k = rand() < 0.8 ? gen.int(2, 4)(rand) : gen.int(5, valid.length)(rand);
    const order: Rec[] = valid.slice(0, k);
    for (let i = gen.int(0, k)(rand); i > 0; i--)
      order.push(altered(w, valid[gen.int(0, k - 1)(rand)] as Signed, gen.pick(CHANGES)(rand)));
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [order[i], order[j]] = [order[j] as Rec, order[i] as Rec];
    }
    return { k, order, seed: gen.int(1, 2 ** 31)(rand) };
  };
  await forAllAsync(
    'C5: at once',
    batch,
    async ({ k, order, seed }) => {
      // A store that takes a seeded, uneven while to read and to write, as one on a disk does.
      const rand = mulberry32(seed);
      const pause = async (): Promise<void> => {
        for (let i = Math.floor(rand() * 16); i > 0; i--) await Promise.resolve();
      };
      const box = memoryStorage(() => 0);
      const slow: StorageBox = {
        ...box,
        log: async () => {
          await pause();
          const l = await box.log();
          await pause();
          return l;
        },
        append: async (r) => {
          await pause();
          const out = await box.append(r);
          await pause();
          return out;
        },
      };
      const door = new Door(slow, at);
      await Promise.all(order.map((r) => door.arrive(r)));
      const view = PenLog.of(await box.log());
      return json(view.records().map(json).sort()) === json(valid.slice(0, k).map(json).sort());
    },
    { seed: 9, runs: 400 },
  );
});

test('a batch through Door.arriveMany leaves the same store and verdicts as one at a time', async () => {
  const valid = await election();
  const w = world();
  const at = { concepts: sharedRegistry(), directory: w.directory };
  const alteredCopies = CHANGES.map((change, i) => altered(w, valid[i] as Signed, change));
  // The earliest records arrive last, so most of the valid set waits and then cascades; the
  // altered copies on either side of the cascade are refused or kept waiting exactly as before.
  const order: Rec[] = [...alteredCopies, ...[...valid].reverse()];
  const run = async (batched: boolean) => {
    const box = memoryStorage(() => 0);
    const door = new Door(box, at);
    const verdicts: unknown[] = [];
    if (batched) verdicts.push(...(await door.arriveMany(order)));
    else for (const r of order) verdicts.push(await door.arrive(r));
    return {
      verdicts,
      log: await box.log(),
      aside: await box.quarantined(),
      pending: door.pending(),
    };
  };
  expect(await run(true)).toEqual(await run(false));
});

test('a batch through arrivalDoor leaves the same store as one record at a time', async () => {
  const valid = await election();
  // A daemon holds the founding six already (they entered by its own verbs or a join transfer).
  // The officer's own later records, in written order, show which of them its daemon accepts
  // from the seeded founding; the rest wait on parties not in this subset.
  const held = valid.slice(0, 6);
  const feed = async (order: readonly Rec[], batched: boolean) => {
    const box = memoryStorage(() => 0);
    for (const r of held) await box.append(r);
    const door = arrivalDoor(box, CONCEPTS_FOR.officer());
    if (batched) await door.arriveMany(order);
    else for (const r of order) await door(r);
    return { log: await box.log(), aside: await box.quarantined() };
  };
  const rest = valid.filter((r) => r.author === 'o1').slice(6);
  const baseline = await feed(rest, false);
  const acceptedIds = new Set(baseline.log.map((r) => r.id));
  const accepted = rest.filter((r) => acceptedIds.has(r.id));
  // Put the last accepted record first: its dependencies arrive later in order, so the door
  // waits on it and resolves it as the rest of the set enters the held log.
  const order = [accepted.at(-1)!, ...accepted.slice(0, -1)];
  const oneByOne = await feed(order, false);
  const batch = await feed(order, true);
  expect(batch).toEqual(oneByOne);
  expect(batch.log).toHaveLength(held.length + accepted.length);
  expect(batch.log.some((r) => r.id === accepted.at(-1)!.id)).toBe(true);
});

test('an arrival door fed by its store keeps the state a rebuild gives, in any arrival order', async () => {
  // A door fed by its store takes each record into its held state as it enters, and rebuilds only
  // when the order could change a name's key; with several senders records arrive out of canonical
  // order all the time (2026-12-18). Whatever the order, it ends where a door that rebuilds its
  // state from the store at every arrival ends, for an officer and for a member.
  const valid = await election();
  const held = valid.slice(0, 6);
  const rest = valid.slice(6);
  const feed = async (order: readonly Rec[], fed: boolean, asMember: boolean) => {
    const inner = memoryStorage(() => 0);
    for (const r of held) await inner.append(r);
    const w = watched(inner);
    const door = arrivalDoor(
      w.box,
      CONCEPTS_FOR[asMember ? 'voter' : 'officer'](),
      () => false,
      asMember,
      undefined,
      fed ? w.tap() : undefined,
    );
    for (const r of order) await door(r);
    return { log: await w.box.log(), aside: await w.box.quarantined() };
  };
  for (let seed = 1; seed <= 12; seed++) {
    const rand = mulberry32(seed);
    const order: Rec[] = [...rest];
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [order[i], order[j]] = [order[j] as Rec, order[i] as Rec];
    }
    for (const asMember of [false, true]) {
      const rebuilt = await feed(order, false, asMember);
      expect(rebuilt.log.length).toBeGreaterThan(held.length);
      expect(await feed(order, true, asMember)).toEqual(rebuilt);
    }
  }
});
