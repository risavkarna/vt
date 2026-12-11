/**
 * The laws of an administration change (plan 2.1, second slice), on the records and validators
 * alone: a replica admits the next administration only with the `rad` quorum of the administration
 * current when its session opened (D2's AdminSignature facade), more signatures never undo that
 * (E6, and `docs/spec/lean/Quorum.lean`), and a change takes effect no sooner than 300 s after it
 * is made on a holder outside a test run (D4). The verbs that write these records are compared with upstream's
 * by the differential runner.
 */

import { bytesToHex, generateSigningKey, signingPublicKey } from '@cosys/crypto';
import { PenLog, gen, type Gen, type Rec } from '@cosys/meta';
import { expect, test } from 'vitest';

import { authorityRegistry, key, AUTHORITY, USER } from '../../src/concepts';
import {
  ADMIN_CHANGE_DELAY_MS,
  RAD,
  cancellationRecord,
  cosignRecord,
  currentAdmin,
  effectiveAtOf,
  promotionRecords,
  proposeRecords,
  toSecond,
  type Policy,
  type RosterEntry,
} from '../../src/governance/admin';
import { ALL_SCOPES, found, userIdOf } from '../../src/governance/found';
import { answerRecord, invitationRecord, inviteKeyPair } from '../../src/governance/invite';
import { record } from '../../src/records';
import { Directory, Signer, type Signed } from '../../src/signing';
import { validate, type Doorway, type Verdict } from '../../src/validation';
import { forAllAsync, keeps } from '../support/law';

const T0 = Date.UTC(2026, 11, 11, 9, 0, 0);
const NETWORK = '00000000-0000-4000-8000-000000000001';
const AUTH = '00000000-0000-4000-8000-000000000002';

interface Person {
  readonly id: string;
  readonly signer: Signer;
}

/** A person whose user id is H16 of their key, as an officer's is. */
const person = (): Person => {
  const secret = generateSigningKey();
  const id = userIdOf(bytesToHex(signingPublicKey(secret)));
  return { id, signer: new Signer(id, 'person', secret) };
};

/** A holder of one network: what it holds, who may sign, and how short a delay it admits. */
class Holder {
  log = PenLog.empty();
  readonly directory = new Directory();
  constructor(public adminDelayMs: number = ADMIN_CHANGE_DELAY_MS) {}
  get at(): Doorway {
    return {
      concepts: authorityRegistry(),
      directory: this.directory,
      adminDelayMs: this.adminDelayMs,
    };
  }
  verdict(r: Rec): Verdict {
    return validate(r, this.log, this.at);
  }
  /** Admits a record that validates, and says what the validator said. */
  offer(r: Rec): Verdict {
    const v = this.verdict(r);
    if (v === 'valid') this.log = this.log.append(r);
    return v;
  }
  take(r: Rec): void {
    const v = this.offer(r);
    if (v !== 'valid') throw new Error(`${r.concept}: ${JSON.stringify(v)}`);
  }
}

const signedBy = (p: Person, r: Rec): Signed => p.signer.sign(r);

/** A network founded by `founder`, with `others` as users of it, on a holder. */
function network(holder: Holder, founder: Person, others: readonly Person[]): Rec {
  for (const p of [founder, ...others]) holder.directory.add(p.id, p.signer.key, 'person');
  const f = found(
    {
      name: 'River Town',
      authorityName: 'River Town Authority',
      domain: 'authority.vt.invalid',
      adminName: 'Founder',
      adminTitle: 'Chair',
      electionType: 'o',
      relays: ['/ip4/127.0.0.1/tcp/1/p2p/relaytest'],
      officer: { id: founder.id, key: founder.signer.key },
      at: T0,
    },
    { authority: AUTH, network: NETWORK },
  );
  for (const r of f.records) holder.take(signedBy(founder, r));
  const authority = holder.log.records().find((r) => r.concept === key(AUTHORITY))!;
  // Each other user accepts the founder's invitation, so a change may add them (D1).
  for (const [i, p] of others.entries()) {
    const user = record({
      concept: key(USER),
      author: p.id,
      stamp: T0,
      entity: `network/${NETWORK}/user/${p.id}`,
      body: { id: p.id, name: `Officer ${i + 2}`, network: NETWORK },
    });
    holder.take(signedBy(p, user));
    const { inviteKey, signer } = inviteKeyPair();
    holder.directory.add(signer.name, inviteKey, 'person');
    const invitation = invitationRecord({
      authority,
      name: `Officer ${i + 2}`,
      title: 'Clerk',
      scopes: [...ALL_SCOPES],
      inviteKey,
      by: founder.id,
      at: T0,
    });
    holder.take(signedBy(founder, invitation));
    holder.take(signer.sign(answerRecord(invitation, p.id, T0)));
  }
  return authority;
}

const entry = (p: Person, name: string, scopes: readonly string[]): RosterEntry => ({
  proposedName: name,
  user: p.id,
  title: 'Clerk',
  scopes: [...scopes].sort(),
});

const policies = (rad: number): Policy[] =>
  ALL_SCOPES.map((policy) => ({ policy, threshold: policy === RAD ? rad : 1 }));

/**
 * One administration change proposed by `proposer`, with `cosigners` adding their signatures and
 * `promoter` (the proposer unless named) writing the next administration.
 */
function change(
  holder: Holder,
  authority: Rec,
  proposer: Person,
  roster: readonly RosterEntry[],
  thresholds: readonly Policy[],
  at: number,
  delayMs: number,
  cosigners: readonly Person[] = [],
  promoter: Person = proposer,
): { proposal: Signed; session: Signed; cosigns: Signed[]; promotion: Signed[] } {
  const current = currentAdmin(holder.log.records(), AUTH, at)!;
  const effectiveAt = effectiveAtOf(at, delayMs);
  const { proposal, session } = proposeRecords({
    authority,
    current,
    roster,
    thresholds,
    effectiveAt,
    by: proposer.id,
    at,
  });
  const cosigns = cosigners.map((c) => signedBy(c, cosignRecord(session, c.id, at + 1)));
  const promotion = promotionRecords(authority, proposal, session, promoter.id, at + 2).map((r) =>
    signedBy(promoter, r),
  );
  return {
    proposal: signedBy(proposer, proposal),
    session: signedBy(proposer, session),
    cosigns,
    promotion,
  };
}

interface Case {
  /** How many officers the second administration has, the founder first. */
  readonly n: number;
  /** Which of them hold `rad`; the founder always does. */
  readonly rad: readonly boolean[];
  /** The `rad` threshold of the second administration. */
  readonly need: number;
  /** Which officer proposes the third change; any officer may, `rad` or not. */
  readonly proposer: number;
  /** Which of the other `rad` holders cosign it. */
  readonly signs: readonly boolean[];
}

const cases: Gen<Case> = (r) => {
  const n = gen.int(2, 5)(r);
  const rad = Array.from({ length: n }, (_, i) => i === 0 || r() < 0.6);
  const holders = rad.filter(Boolean).length;
  const need = gen.int(1, holders)(r);
  const proposer = gen.int(0, n - 1)(r);
  const signs = rad.map((h, i) => h && i !== proposer && r() < 0.6);
  return { n, rad, need, proposer, signs };
};

/**
 * The founder installs a second administration of `n` officers at once (a test holder's delay of
 * 0); one of them proposes a third, which the chosen `rad` holders cosign, and a `rad` signer, or
 * the proposer when none signed, writes it. Returns the third change's records, not yet offered,
 * the holder, and how many `rad` holders signed.
 */
function scene(c: Case, delayMs = ADMIN_CHANGE_DELAY_MS) {
  const holder = new Holder(0);
  const people = Array.from({ length: c.n }, person);
  const [founder, ...others] = people as [Person, ...Person[]];
  const authority = network(holder, founder, others);
  const roster = people.map((p, i) =>
    entry(p, `Officer ${i + 1}`, c.rad[i] ? ['rn', RAD] : ['rn']),
  );
  const second = change(holder, authority, founder, roster, policies(c.need), T0 + 1000, 0);
  for (const r of [second.proposal, second.session, ...second.promotion]) holder.take(r);
  const at = T0 + 5000;
  const proposer = people[c.proposer]!;
  const cosigners = people.filter((_, i) => c.signs[i]);
  const radSigners = people.filter((_, i) => c.rad[i] && (i === c.proposer || c.signs[i]));
  const third = change(
    holder,
    authority,
    proposer,
    [entry(founder, 'Officer 1', ALL_SCOPES)],
    policies(1),
    at,
    delayMs,
    cosigners,
    radSigners[0] ?? proposer,
  );
  return { holder, people, third, signed: radSigners.length };
}

// D2 for its AdminSignature facade. D2 stays on the ratchet until its ElectionKey and VoteBlock
// facades are kept too, so this is a plain test and not a `keeps` one.
test('D2 (AdminSignature): the next administration is admitted exactly when the rad quorum of the current one signed it', async () => {
  await forAllAsync(
    'D2',
    cases,
    async (c) => {
      const { holder, third, signed } = scene(c);
      for (const r of [third.proposal, third.session, ...third.cosigns]) holder.take(r);
      const v = holder.verdict(third.promotion[0]!);
      if (signed >= c.need) return v === 'valid';
      // Below the quorum the change waits; a proposer without `rad` cannot write it either way.
      return typeof v === 'object' && ('pending' in v || (signed === 0 && 'refused' in v));
    },
    { seed: 31, runs: 150 },
  );
});

test('a cosign by an officer without the scope, or by a stranger, is refused and never counts', () => {
  const c: Case = {
    n: 3,
    rad: [true, false, true],
    need: 2,
    proposer: 0,
    signs: [false, false, false],
  };
  const { holder, people, third } = scene(c);
  for (const r of [third.proposal, third.session]) holder.take(r);
  const [, noRad] = people as [Person, Person, Person];
  const bad = signedBy(noRad, cosignRecord(third.session, noRad.id, T0 + 6000));
  expect(holder.offer(bad)).toEqual({
    refused: "it is signed by an officer who holds the session's scope",
  });
  const stranger = person();
  holder.directory.add(stranger.id, stranger.signer.key, 'person');
  expect(
    holder.offer(signedBy(stranger, cosignRecord(third.session, stranger.id, T0 + 6000))),
  ).toHaveProperty('refused');
  expect(holder.verdict(third.promotion[0]!)).toHaveProperty('pending');
});

keeps(
  'E6',
  'more signatures never unseal an administration change, in any order they arrive',
  async () => {
    await forAllAsync(
      'E6',
      gen.tuple(cases, (r) => Array.from({ length: 5 }, () => r())),
      async ([c, keys]) => {
        const { holder, third } = scene({
          ...c,
          signs: c.rad.map((h, i) => h && i !== c.proposer),
        });
        for (const r of [third.proposal, third.session]) holder.take(r);
        // The cosigns arrive in a seeded order; after each, a sealed change stays sealed.
        const order = third.cosigns
          .map((r, i) => ({ r, k: keys[i]! }))
          .sort((a, b) => a.k - b.k)
          .map((x) => x.r);
        let wasSealed = holder.verdict(third.promotion[0]!) === 'valid';
        for (const r of order) {
          holder.take(r);
          const now = holder.verdict(third.promotion[0]!) === 'valid';
          if (wasSealed && !now) return false;
          wasSealed = now;
        }
        return wasSealed;
      },
      { seed: 32, runs: 100 },
    );
  },
);

keeps(
  'D4',
  'outside a test run, a change takes effect no sooner than 300 s after it is signed',
  async () => {
    await forAllAsync(
      'D4',
      gen.tuple(gen.int(0, 600_000), gen.int(0, 999)),
      async ([delay, ms]) => {
        const holder = new Holder();
        const founder = person();
        const authority = network(holder, founder, []);
        const at = T0 + 1000 + ms;
        const c = change(
          holder,
          authority,
          founder,
          [entry(founder, 'Founder', ALL_SCOPES)],
          policies(1),
          at,
          delay,
        );
        const verdicts = [c.proposal, c.session, ...c.promotion].map((r) => holder.offer(r));
        const admitted = verdicts.every((v) => v === 'valid');
        const promoted = holder.log.get(c.promotion[0]!.id);
        const gap = promoted
          ? (promoted.body as { effectiveAt: number }).effectiveAt - toSecond(c.session.stamp)
          : null;
        // The time is to the second, so a delay up to 999 ms short may still reach the next second.
        if (delay >= ADMIN_CHANGE_DELAY_MS && !admitted) return false;
        if (delay < ADMIN_CHANGE_DELAY_MS - 999 && admitted) return false;
        return !admitted || (gap !== null && gap >= 300_000);
      },
      { seed: 33, runs: 150 },
    );
  },
);

test('a test holder admits the delay a run chose, and never a time before the change was made', () => {
  const holder = new Holder(0);
  const founder = person();
  const authority = network(holder, founder, []);
  const at = T0 + 1000;
  const c = change(
    holder,
    authority,
    founder,
    [entry(founder, 'Founder', ALL_SCOPES)],
    policies(1),
    at,
    0,
  );
  for (const r of [c.proposal, c.session, ...c.promotion]) holder.take(r);
  expect(currentAdmin(holder.log.records(), AUTH, at)?.id).toBe(c.promotion[0]!.id);
  const back = change(
    holder,
    authority,
    founder,
    [entry(founder, 'Founder', ALL_SCOPES)],
    policies(1),
    at + 1000,
    -2000,
  );
  expect(holder.offer(back.proposal)).toEqual({
    refused: 'it takes effect no sooner than the delay after it is made',
  });
});

test('a rad officer cancels a change before it takes effect, and the current administration stays', () => {
  const holder = new Holder();
  const founder = person();
  const authority = network(holder, founder, []);
  const at = T0 + 1000;
  const c = change(
    holder,
    authority,
    founder,
    [entry(founder, 'Founder', ['rn', RAD])],
    policies(1),
    at,
    ADMIN_CHANGE_DELAY_MS,
  );
  for (const r of [c.proposal, c.session, ...c.promotion]) holder.take(r);
  const first = currentAdmin(holder.log.records(), AUTH, at)!;
  const promoted = c.promotion[0]!;
  const effective = (promoted.body as { effectiveAt: number }).effectiveAt;
  expect(currentAdmin(holder.log.records(), AUTH, effective)?.id).toBe(promoted.id);

  // Too late: at its effective time the change is in force.
  const late = signedBy(founder, cancellationRecord(promoted, founder.id, effective));
  expect(holder.offer(late)).toEqual({
    refused: 'the change has not taken effect when it is cancelled',
  });
  // A stranger cannot cancel it.
  const stranger = person();
  holder.directory.add(stranger.id, stranger.signer.key, 'person');
  const theirs = signedBy(stranger, cancellationRecord(promoted, stranger.id, at + 10));
  expect(holder.offer(theirs)).toEqual({
    refused: 'it is signed by a rad officer of the current administration',
  });
  // The founder, a rad officer now, can.
  holder.take(signedBy(founder, cancellationRecord(promoted, founder.id, at + 10)));
  expect(currentAdmin(holder.log.records(), AUTH, effective + 60_000)?.id).toBe(first.id);
});

test('officer signatures are reserved: an agent key never opens, cosigns or cancels', () => {
  const holder = new Holder(0);
  const founder = person();
  const authority = network(holder, founder, []);
  const c = change(
    holder,
    authority,
    founder,
    [entry(founder, 'Founder', ALL_SCOPES)],
    policies(1),
    T0 + 1000,
    0,
  );
  const agent = new Signer(founder.id, 'agent');
  for (const r of [
    c.session,
    cosignRecord(c.session, founder.id, T0 + 2000),
    cancellationRecord(c.proposal, founder.id, T0 + 2000),
  ])
    expect(() => agent.sign(r)).toThrow(/an agent key never signs/);
});

test('a session opens under the administration current when it opens, and no other', () => {
  const { holder, people, third } = scene({
    n: 2,
    rad: [true, true],
    need: 2,
    proposer: 0,
    signs: [false, false],
  });
  // The third change's session names the founding administration, whose quorum is the founder
  // alone, though the second one is current when it opens.
  const { concept, author, stamp, entity, refs, body } = third.session;
  const stale = signedBy(
    people[0]!,
    record({ concept, author, stamp, entity, refs, body: { ...(body as object), admin: T0 } }),
  );
  holder.take(third.proposal);
  expect(holder.offer(stale)).toEqual({
    refused: 'it is opened by an officer of the administration current when it opens',
  });
});

test('the quorum is that of the administration the session opened under, not the one current later', () => {
  const holder = new Holder(0);
  const founder = person();
  const other = person();
  const authority = network(holder, founder, [other]);
  // A change opened under the founding administration, whose quorum is the founder alone.
  const at = T0 + 500;
  const founding = currentAdmin(holder.log.records(), AUTH, at)!;
  const { proposal, session } = proposeRecords({
    authority,
    current: founding,
    roster: [entry(founder, 'Founder', ALL_SCOPES)],
    thresholds: policies(1),
    effectiveAt: effectiveAtOf(at),
    by: founder.id,
    at,
  });
  holder.take(signedBy(founder, proposal));
  holder.take(signedBy(founder, session));
  // Meanwhile a second administration, whose quorum is both officers, takes effect at once.
  const second = change(
    holder,
    authority,
    founder,
    [entry(founder, 'Officer 1', ['rn', RAD]), entry(other, 'Officer 2', ['rn', RAD])],
    policies(2),
    T0 + 1000,
    0,
  );
  for (const r of [second.proposal, second.session, ...second.promotion]) holder.take(r);
  expect(currentAdmin(holder.log.records(), AUTH, T0 + 2000)?.id).toBe(second.promotion[0]!.id);
  // The first change is still sealed by the founder's one signature.
  for (const r of promotionRecords(authority, proposal, session, founder.id, T0 + 2000))
    expect(holder.offer(signedBy(founder, r))).toBe('valid');
});

test('times compare to the second: a change in the founding second is current once made, as the later one', () => {
  const holder = new Holder(0);
  const founder = person();
  const authority = network(holder, founder, []);
  // The founding took effect at T0; a change made 400 ms later with no delay takes effect at the
  // same second, and is the one current from then on.
  const c = change(
    holder,
    authority,
    founder,
    [entry(founder, 'Founder', ['rn', RAD])],
    policies(1),
    T0 + 400,
    0,
  );
  for (const r of [c.proposal, c.session, ...c.promotion]) holder.take(r);
  expect(currentAdmin(holder.log.records(), AUTH, T0 + 900)?.id).toBe(c.promotion[0]!.id);
});
