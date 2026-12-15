/**
 * Law D1 for officer invitations (plan 2.1, third slice): what a person sends an authority is
 * admitted only while a pairing of the two stands. An invitation pairs them; the invitee answers
 * with the invitation key, and the answer that counts is the first one made while the invitation
 * was neither withdrawn nor expired. A change adds an officer only once that person accepted one.
 *
 * Each history here is drawn from a seed: an invitation, resends, withdrawals and answers, each
 * made after the last, some after the invitation expires. The replica's read of it is checked
 * against a replay that walks the same records one at a time, and against every order of arrival.
 */

import { PenLog, gen, type Gen, type Rec } from '@cosys/meta';
import { bytesToHex, generateSigningKey, signingPublicKey } from '@cosys/crypto';
import { expect, test } from 'vitest';

import { authorityRegistry, key, AUTHORITY, USER } from '../../src/concepts';
import {
  RAD,
  currentAdmin,
  effectiveAtOf,
  proposeRecords,
  toSecond,
  type Policy,
} from '../../src/governance/admin';
import { ALL_SCOPES, found, userIdOf } from '../../src/governance/found';
import {
  INVITATION_SPAN_MS,
  acceptedInvitees,
  answerRecord,
  chainOf,
  chainsOf,
  countedAnswer,
  invitationRecord,
  inviteKeyPair,
  liveInvitations,
  resendRecord,
  standingAt,
  withdrawalRecord,
} from '../../src/governance/invite';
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
const person = (): Person => {
  const secret = generateSigningKey();
  const id = userIdOf(bytesToHex(signingPublicKey(secret)));
  return { id, signer: new Signer(id, 'person', secret) };
};

class Holder {
  log = PenLog.empty();
  readonly directory = new Directory();
  get at(): Doorway {
    return { concepts: authorityRegistry(), directory: this.directory, adminDelayMs: 0 };
  }
  verdict(r: Rec): Verdict {
    return validate(r, this.log, this.at);
  }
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

/** A network founded by `founder`, with `others` as its users. */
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
  for (const r of f.records) holder.take(founder.signer.sign(r));
  for (const p of others)
    holder.take(
      p.signer.sign(
        record({
          concept: key(USER),
          author: p.id,
          stamp: T0,
          entity: `network/${NETWORK}/user/${p.id}`,
          body: { id: p.id, name: 'Asha Rai', network: NETWORK },
        }),
      ),
    );
  return holder.log.records().find((r) => r.concept === key(AUTHORITY))!;
}

type Step =
  | { readonly kind: 'resend'; readonly gap: number }
  | { readonly kind: 'withdraw'; readonly gap: number; readonly version: number }
  | {
      readonly kind: 'answer';
      readonly gap: number;
      readonly version: number;
      readonly yes: boolean;
    };

/** Up to eight steps after the invitation, each 1 s to 25 min after the last. */
const steps: Gen<Step[]> = (r) =>
  Array.from({ length: gen.int(1, 8)(r) }, (): Step => {
    const gap = gen.int(1, 1500)(r) * 1000;
    const kind = gen.pick(['resend', 'withdraw', 'answer', 'answer'] as const)(r);
    const version = gen.int(0, 7)(r);
    return kind === 'resend'
      ? { kind, gap }
      : kind === 'withdraw'
        ? { kind, gap, version }
        : { kind, gap, version, yes: r() < 0.7 };
  });

interface Scene {
  readonly holder: Holder;
  readonly authority: Rec;
  readonly founder: Person;
  readonly invitee: Person;
  /** Every record the history makes, in the order it makes them, whether a replica takes it or not. */
  readonly made: Signed[];
}

/** The founder invites the invitee, then the steps, each validated as it is made. */
function history(plan: readonly Step[]): Scene {
  const holder = new Holder();
  const founder = person();
  const invitee = person();
  const authority = network(holder, founder, [invitee]);
  const { inviteKey, signer } = inviteKeyPair();
  holder.directory.add(signer.name, inviteKey, 'person');
  let at = T0 + 1000;
  const first = founder.signer.sign(
    invitationRecord({
      authority,
      name: 'Asha Rai',
      title: 'Clerk',
      scopes: [RAD],
      inviteKey,
      by: founder.id,
      at,
    }),
  );
  const made: Signed[] = [first];
  const versions: Rec[] = [first];
  holder.offer(first);
  for (const s of plan) {
    at += s.gap;
    const version = (i: number): Rec => versions[i % versions.length]!;
    const r =
      s.kind === 'resend'
        ? founder.signer.sign(resendRecord(versions[versions.length - 1]!, founder.id, at))
        : s.kind === 'withdraw'
          ? founder.signer.sign(withdrawalRecord(version(s.version), founder.id, at))
          : signer.sign(answerRecord(version(s.version), s.yes ? invitee.id : undefined, at));
    made.push(r);
    if (holder.offer(r) === 'valid' && s.kind === 'resend') versions.push(r);
  }
  return { holder, authority, founder, invitee, made };
}

/**
 * The replay: walks the records a replica took in the order they were made and keeps the
 * invitation's state, as upstream's engine keeps its rows. A resend reopens what an earlier
 * withdrawal closed (upstream's backstop); the first answer made while open is the one.
 */
function replay(records: readonly Rec[], expiration: number): string | undefined {
  let head: Rec | undefined;
  let closed = false;
  const versions = new Set<string>();
  for (const r of records) {
    if (r.concept === 'invitation@1') {
      head = r;
      versions.add(r.id);
      closed = false;
    } else if (r.concept === 'invitation_cancellation@1') {
      const t = r.refs[0]!.target;
      if (t === head?.id || (versions.has(t) && r.stamp > head!.stamp)) closed = true;
    } else if (r.concept === 'invitation_answer@1') {
      if (!closed && toSecond(r.stamp) < expiration) return r.id;
    }
  }
  return undefined;
}

const inOrder = (log: PenLog): Rec[] =>
  [...log.records()].sort((a, b) => a.stamp - b.stamp || (a.id < b.id ? -1 : 1));

keeps(
  'D1',
  'the answer that counts was made while its invitation stood, whatever order it arrives in',
  async () => {
    await forAllAsync(
      'D1',
      gen.tuple(steps, (r) => Array.from({ length: 12 }, () => r())),
      async ([plan, keys]) => {
        const { holder, made } = history(plan);
        const records = holder.log.records();
        const chain = chainsOf(records, AUTH)[0]!;
        const expiration = (chain.versions[0]!.body as { expiration: number }).expiration;
        const counted = countedAnswer(records, chain, Number.MAX_SAFE_INTEGER);
        // The read agrees with the replay.
        if (counted?.id !== replay(inOrder(holder.log), expiration)) return false;
        // An answer counts only before the invitation expires, and is by the invitation key.
        if (counted && toSecond(counted.stamp) >= expiration) return false;
        // Every order of arrival admits the same records and counts the same answer (C5).
        const arriving = made
          .map((r, i) => ({ r, k: keys[i % keys.length]! + i / 1000 }))
          .sort((a, b) => a.k - b.k)
          .map((x) => x.r);
        const other = new Holder();
        for (const [name, h] of [...holderKeys(holder)]) other.directory.add(name, h, 'person');
        other.log = PenLog.of(records.filter((r) => !made.some((m) => m.id === r.id)));
        let progress = true;
        const waiting = [...arriving];
        while (progress) {
          progress = false;
          for (const r of [...waiting]) {
            if (other.offer(r) === 'valid') {
              waiting.splice(waiting.indexOf(r), 1);
              progress = true;
            }
          }
        }
        const same = (a: PenLog, b: PenLog): boolean =>
          JSON.stringify(
            a
              .records()
              .map((r) => r.id)
              .sort(),
          ) ===
          JSON.stringify(
            b
              .records()
              .map((r) => r.id)
              .sort(),
          );
        if (!same(holder.log, other.log)) return false;
        const again = chainsOf(other.log.records(), AUTH)[0]!;
        return (
          countedAnswer(other.log.records(), again, Number.MAX_SAFE_INTEGER)?.id === counted?.id
        );
      },
      { seed: 41, runs: 200 },
    );
  },
);

/** The names and keys a holder's directory was given, for a second holder of the same network. */
function holderKeys(h: Holder): Map<string, string> {
  const out = new Map<string, string>();
  for (const r of h.log.records()) {
    const signer = (r as Signed).sig !== undefined ? r.author : undefined;
    const held = signer === undefined ? undefined : h.directory.get(signer);
    if (signer !== undefined && held) out.set(signer, held.key);
  }
  return out;
}

test('an answer is by the invitation key, names a held invitation, and comes before it expires', () => {
  const { holder, authority, founder, invitee } = history([]);
  const invitation = chainsOf(holder.log.records(), AUTH)[0]!.versions[0]!;
  const exp = (invitation.body as { expiration: number }).expiration;
  // Another key, even one the directory knows, cannot answer it.
  const other = inviteKeyPair();
  holder.directory.add(other.signer.name, other.inviteKey, 'person');
  const forged = answerRecord(invitation, invitee.id, invitation.stamp + 1000);
  expect(
    holder.verdict(other.signer.sign({ ...forged, author: other.signer.name } as Rec)),
  ).toHaveProperty('refused');
  // The invitee's own key is not the invitation key.
  expect(
    holder.verdict(invitee.signer.sign({ ...forged, author: invitee.id } as Rec)),
  ).toHaveProperty('refused');
  // An answer to an invitation not held waits for it.
  const unknown = inviteKeyPair();
  holder.directory.add(unknown.signer.name, unknown.inviteKey, 'person');
  const elsewhere = invitationRecord({
    authority,
    name: 'Ben Ode',
    title: 'Clerk',
    scopes: ['rn'],
    inviteKey: unknown.inviteKey,
    by: founder.id,
    at: T0 + 2000,
  });
  expect(
    holder.verdict(unknown.signer.sign(answerRecord(elsewhere, undefined, T0 + 3000))),
  ).toHaveProperty('pending');
  // It expires an hour after it is made.
  expect(exp).toBe(invitation.stamp + INVITATION_SPAN_MS);
});

test('an invitation stands until the second its expiry falls in: then it is not listed, not answered', () => {
  const { holder, authority, founder, invitee } = history([]);
  // Made part way through a second, so its expiry is too: upstream compares the canonical second
  // of the time with the fractional expiry.
  const { inviteKey, signer } = inviteKeyPair();
  holder.directory.add(signer.name, inviteKey, 'person');
  const made = T0 + 2500;
  const invitation = founder.signer.sign(
    invitationRecord({
      authority,
      name: 'Ben Ode',
      title: 'Clerk',
      scopes: [RAD],
      inviteKey,
      by: founder.id,
      at: made,
    }),
  );
  holder.take(invitation);
  const exp = made + INVITATION_SPAN_MS;
  const chain = chainOf(holder.log.records(), invitation)!;
  const live = (at: number): string[] =>
    liveInvitations(holder.log.records(), AUTH, at).map((r) => r.id);
  // Within the expiry's own second, before the next one begins, it still stands.
  for (const at of [exp - 1000, exp, exp + 499]) {
    expect(standingAt(holder.log.records(), chain, at).status, `at +${at - exp}`).toBe('live');
    expect(live(at)).toContain(invitation.id);
    expect(holder.verdict(signer.sign(answerRecord(invitation, invitee.id, at)))).toBe('valid');
  }
  // From the next second on, it is no longer valid: not listed, and an answer is refused.
  for (const at of [exp + 500, exp + 60_000]) {
    expect(standingAt(holder.log.records(), chain, at).status, `at +${at - exp}`).toBe(
      'no-longer-valid',
    );
    expect(live(at)).not.toContain(invitation.id);
    expect(holder.verdict(signer.sign(answerRecord(invitation, invitee.id, at)))).toHaveProperty(
      'refused',
    );
  }
});

test('only an officer sends an invitation, and only its sender or a rad officer resends or withdraws it', () => {
  const { holder, authority, founder, invitee } = history([]);
  const invitation = chainsOf(holder.log.records(), AUTH)[0]!.versions[0]!;
  const { inviteKey } = inviteKeyPair();
  const by = (p: Person, at: number): Rec =>
    p.signer.sign(
      invitationRecord({
        authority,
        name: 'Ben Ode',
        title: 'Clerk',
        scopes: ['rn'],
        inviteKey,
        by: p.id,
        at,
      }),
    );
  // A user who is no officer cannot invite, resend or withdraw.
  expect(holder.verdict(by(invitee, T0 + 5000))).toHaveProperty('refused');
  expect(
    holder.verdict(invitee.signer.sign(resendRecord(invitation, invitee.id, T0 + 5000))),
  ).toHaveProperty('refused');
  expect(
    holder.verdict(invitee.signer.sign(withdrawalRecord(invitation, invitee.id, T0 + 5000))),
  ).toHaveProperty('refused');
  // The founder can; a resend after the expiry cannot be made.
  expect(holder.verdict(by(founder, T0 + 5000))).toBe('valid');
  expect(holder.verdict(founder.signer.sign(resendRecord(invitation, founder.id, T0 + 5000)))).toBe(
    'valid',
  );
  const late = invitation.stamp + INVITATION_SPAN_MS;
  expect(
    holder.verdict(founder.signer.sign(resendRecord(invitation, founder.id, late))),
  ).toHaveProperty('refused');
  // An invitation that offers more than it may, or expires later than an hour on, is refused.
  const body = invitation.body as Record<string, unknown>;
  const reshaped = (b: Record<string, unknown>): Rec =>
    founder.signer.sign(
      record({ ...invitation, stamp: invitation.stamp, body: { ...body, ...b } }),
    );
  expect(holder.verdict(reshaped({ expiration: late + 1000 }))).toHaveProperty('refused');
  expect(holder.verdict(reshaped({ scopes: [] }))).toHaveProperty('refused');
  expect(holder.verdict(reshaped({ type: 'au' }))).toHaveProperty('refused');
});

test('a change adds an officer only once they accepted an invitation, and the read shows who', () => {
  const holder = new Holder();
  const founder = person();
  const invitee = person();
  const authority = network(holder, founder, [invitee]);
  const at = T0 + 10_000;
  const policies: Policy[] = ALL_SCOPES.map((policy) => ({ policy, threshold: 1 }));
  const add = (): Rec => {
    const current = currentAdmin(holder.log.records(), AUTH, at)!;
    return founder.signer.sign(
      proposeRecords({
        authority,
        current,
        roster: [
          {
            proposedName: 'Founder',
            user: founder.id,
            title: 'Chair',
            scopes: [...ALL_SCOPES].sort(),
          },
          { proposedName: 'Asha Rai', user: invitee.id, title: 'Clerk', scopes: [RAD] },
        ],
        thresholds: policies,
        effectiveAt: effectiveAtOf(at, 0),
        by: founder.id,
        at,
      }).proposal,
    );
  };
  // No invitation: the change waits.
  expect(holder.verdict(add())).toHaveProperty('pending');
  const { inviteKey, signer } = inviteKeyPair();
  holder.directory.add(signer.name, inviteKey, 'person');
  const invitation = founder.signer.sign(
    invitationRecord({
      authority,
      name: 'Asha Rai',
      title: 'Clerk',
      scopes: [RAD],
      inviteKey,
      by: founder.id,
      at: T0 + 1000,
    }),
  );
  holder.take(invitation);
  // Invited but not yet answered, or declined: it still waits.
  expect(holder.verdict(add())).toHaveProperty('pending');
  holder.take(signer.sign(answerRecord(invitation, undefined, T0 + 2000)));
  expect(holder.verdict(add())).toHaveProperty('pending');
  const chain = chainsOf(holder.log.records(), AUTH)[0]!;
  expect(standingAt(holder.log.records(), chain, T0 + 3000).status).toBe('answered');
  // A second invitation, accepted: now the change may add them.
  const again = inviteKeyPair();
  holder.directory.add(again.signer.name, again.inviteKey, 'person');
  const second = founder.signer.sign(
    invitationRecord({
      authority,
      name: 'Asha Rai',
      title: 'Clerk',
      scopes: [RAD],
      inviteKey: again.inviteKey,
      by: founder.id,
      at: T0 + 4000,
    }),
  );
  holder.take(second);
  holder.take(again.signer.sign(answerRecord(second, invitee.id, T0 + 5000)));
  expect(holder.verdict(add())).toBe('valid');
  expect(acceptedInvitees(holder.log.records(), AUTH, at)).toEqual([
    { user: invitee.id, name: 'Asha Rai', slot: second.id },
  ]);
});
