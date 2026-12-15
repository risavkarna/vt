/**
 * Track 3's first slice on one officer daemon: the registration policy verbs write records a
 * replica validates, a removal is a retraction that leaves the record in the store, and the view
 * is a fold that gives the same policy whatever order its records arrive in. The answers
 * themselves are compared with upstream's by the differential runner (`test/diff/`, script
 * `registration-policy`).
 */

import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { bytesToHex } from '@cosys/crypto';
import { PenLog, forAll, gen, type Rec } from '@cosys/meta';
import { expect, test } from 'vitest';

import { MemoryHub } from '../../src/boxes/courier';
import { RETRACTION, USER, USER_KEY, authorityRegistry, key } from '../../src/concepts';
import type { Answer, Reply } from '../../src/ctl/protocol';
import { runDaemon, type Daemon } from '../../src/daemon/main';
import { handle } from '../../src/daemon/peer';
import { policyOf, retract } from '../../src/election/policy';
import { Directory, Signer } from '../../src/signing';
import { validate } from '../../src/validation';

async function officer(dir: string): Promise<Daemon> {
  const hub = new MemoryHub();
  const d = await runDaemon(
    {
      role: 'officer',
      label: 'officer',
      party: 'cosys-officer',
      peerDir: dir,
      relayEnv: join(dir, 'relay.env'),
      posture: 'production',
      acceptTokenAttestations: false,
      relayReadyMs: 5000,
    },
    {
      out: () => {},
      exit: () => {},
      courier: (party, on) => hub.join(party, on),
      relays: ['/ip4/127.0.0.1/tcp/1/p2p/relaytest'],
    },
  );
  if (!d) throw new Error('the officer did not boot');
  return d;
}

const call = (d: Daemon, verb: string, args: Answer = {}): Promise<Reply> =>
  handle(d.peer, d.registry, 'officer', verb, args);
const result = async (d: Daemon, verb: string, args: Answer = {}): Promise<Answer> => {
  const reply = await call(d, verb, args);
  if (!reply.body.ok) throw new Error(`${verb}: ${JSON.stringify(reply.body.error)}`);
  return reply.body.result;
};
const code = async (d: Daemon, verb: string, args: Answer): Promise<unknown> => {
  const reply = await call(d, verb, args);
  return reply.body.ok ? 'answered' : (reply.body.error as { code?: unknown }).code;
};

async function withElection(
  run: (d: Daemon, w: Answer, e: Answer, token: string) => Promise<void>,
): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'vt-policy-'));
  const token = join(root, 'a.token');
  writeFileSync(token, `${bytesToHex(new Uint8Array(32).fill(7))}\n`, { mode: 0o600 });
  chmodSync(token, 0o600);
  const d = await officer(join(root, 'run', 'cosys-officer', 'officer'));
  try {
    const network = String(
      (await result(d, 'found', { name: 'River Town', tokenFile: token })).networkHash,
    );
    const election = String(
      (await result(d, 'create-election', { network, tokenFile: token })).electionId,
    );
    const e = { network, election };
    await run(d, { ...e, tokenFile: token, confirm: true }, e, token);
  } finally {
    await d.stop('test');
    rmSync(root, { recursive: true, force: true });
  }
}

/** A replica that knows the officer only from its key record. */
function replica(records: readonly Rec[]): { directory: Directory } {
  const k = records.find((r) => r.concept === key(USER_KEY));
  const directory = new Directory();
  directory.add(k?.author ?? '', String((k?.body as { key?: unknown }).key), 'person');
  return { directory };
}

test('a policy change is a new record and a removal a retraction; a replica validates each in order', async () => {
  await withElection(async (d, w, e) => {
    await result(d, 'set-registration-field', {
      ...w,
      field: 'FirstName',
      tier: 'private',
      requirement: 'optional',
    });
    await result(d, 'set-disclosure-policy', { ...w, field: 'phone', audience: 'district' });
    await result(d, 'set-attestation-policy', { ...w, required: 'false' });
    await result(d, 'set-attestation-policy', { ...w, required: 'true' });
    await result(d, 'remove-attestation-policy', w);
    await result(d, 'remove-registration-field', { ...w, field: 'dob' });

    const records = PenLog.of(await d.peer.storage.log()).records();
    // Nothing is deleted: the firstName question and both requirements are still held.
    const view = policyOf(PenLog.of(records), String(e.election));
    expect(view.fields.map((f) => f.body.fieldName)).toEqual([
      'FirstName',
      'addressLine1',
      'addressLine2',
      'addressLine3',
      'email',
      'lastName',
      'phone',
    ]);
    expect(view.attestation).toBeUndefined();
    expect(records.filter((r) => r.concept === key(RETRACTION))).toHaveLength(3);

    // A replica takes every record, each once what it names is held, as its door does.
    const { directory } = replica(records);
    let log = PenLog.empty();
    let waiting = [...records];
    for (let progress = true; progress && waiting.length > 0;) {
      progress = false;
      for (const r of waiting) {
        const v = validate(r, log, { concepts: authorityRegistry(), directory });
        if (v === 'valid') {
          log = log.append(r);
          progress = true;
        } else expect(v).toHaveProperty('pending');
      }
      waiting = waiting.filter((r) => !log.has(r.id));
    }
    expect(waiting).toEqual([]);

    const policy = await result(d, 'registration-policy', e);
    expect(policy).toMatchObject({
      disclosures: [{ fieldName: 'phone', audience: 'district' }],
      attestationRequired: null,
      issues: { orphanDisclosures: [{ fieldName: 'phone', reason: 'field-not-selective' }] },
    });
  });
});

test('a replica refuses a retraction of anything but a policy, and waits on one by an officer it does not hold', async () => {
  await withElection(async (d) => {
    const records = PenLog.of(await d.peer.storage.log()).records();
    const { directory } = replica(records);
    const held = PenLog.of(records);
    const at = { concepts: authorityRegistry(), directory };
    const secret = new Uint8Array(32).fill(9);
    const stranger = new Signer('u-stranger', 'person', secret);
    directory.add('u-stranger', stranger.key, 'person');

    const user = records.find((r) => r.concept === key(USER)) as Rec;
    const question = records.find(
      (r) => (r.body as { fieldName?: unknown }).fieldName === 'dob',
    ) as Rec;

    expect(validate(stranger.sign(retract('u-stranger', user, 5)), held, at)).toMatchObject({
      refused: `no engine retracts ${key(USER)} yet`,
    });
    expect(validate(stranger.sign(retract('u-stranger', question, 5)), held, at)).toMatchObject({
      pending: expect.stringContaining('u-stranger is not held as a manager'),
    });
  });
});

test('the policy is a fold: any delivery order of its records gives the same view', async () => {
  await withElection(async (d, w, e) => {
    await result(d, 'set-registration-field', {
      ...w,
      field: 'district',
      tier: 'selective',
      requirement: 'optional',
    });
    await result(d, 'set-disclosure-policy', { ...w, field: 'District', audience: 'district' });
    await result(d, 'set-disclosure-policy', { ...w, field: 'district', audience: 'everyone' });
    await result(d, 'set-attestation-policy', { ...w, required: 'false' });
    await result(d, 'set-attestation-policy', { ...w, required: 'true' });
    await result(d, 'remove-registration-field', { ...w, field: 'EMAIL' });
    const records = PenLog.of(await d.peer.storage.log()).records();
    const id = String(e.election);
    const once = JSON.stringify(policyOf(PenLog.of(records), id));
    forAll(
      'the registration policy view is a function of the set of its records',
      gen.deliveries(records),
      (order) => JSON.stringify(policyOf(PenLog.of(order), id)) === once,
      { runs: 100 },
    );
  });
});

test("the policy verbs refuse in upstream's order, and a refusal writes nothing", async () => {
  await withElection(async (d, w, e) => {
    const before = (await d.peer.storage.log()).length;
    const set: Answer = { ...w, field: 'x', tier: 'public', requirement: 'required' };
    expect(await code(d, 'set-registration-field', { ...set, x: 1 })).toBe('bad-arg');
    expect(await code(d, 'set-registration-field', { ...set, confirm: 'yes' })).toBe('bad-arg');
    expect(await code(d, 'set-registration-field', { ...set, field: '9x' })).toBe('field-required');
    expect(await code(d, 'set-registration-field', { ...set, tier: 'secret' })).toBe(
      'tier-invalid',
    );
    expect(await code(d, 'set-registration-field', { ...set, requirement: 'may' })).toBe(
      'requirement-invalid',
    );
    const { tokenFile: _t, ...noToken } = set;
    expect(await code(d, 'set-registration-field', noToken)).toBe('token-absent');
    expect(await code(d, 'set-registration-field', { ...set, election: 'bad id' })).toBe(
      'election-required',
    );
    expect(await code(d, 'set-registration-field', { ...set, election: 'election-1' })).toBe(
      'election-unknown',
    );
    // Registration is open, so every write needs its confirmation.
    const { confirm: _c, ...unconfirmed } = set;
    expect(await code(d, 'set-registration-field', unconfirmed)).toBe('confirmation-required');
    expect(await code(d, 'set-registration-field', { ...set, tokenFile: '/nonexistent' })).toBe(
      'token-refused',
    );
    expect(await code(d, 'remove-registration-field', { ...w, field: 'nope' })).toBe(
      'field-unknown',
    );
    expect(await code(d, 'use-default-registration-fields', w)).toBe('fields-present');
    expect(await code(d, 'set-attestation-policy', { ...w, required: 'yes' })).toBe(
      'required-invalid',
    );
    expect(await code(d, 'set-disclosure-policy', { ...w, field: 'x', audience: 'nobody' })).toBe(
      'audience-invalid',
    );
    const absent = await call(d, 'remove-attestation-policy', w);
    expect(absent.body.ok ? null : absent.body.error).toEqual({
      name: 'Error',
      message: `RegistrationEngine.removeElectionAttestationPolicy: removeElectionAttestationPolicy: ElectionAttestationPolicy not found for electionId=${String(e.election)}`,
      chain: ['Error'],
    });
    expect(await code(d, 'registration-policy', { ...e, confirm: true })).toBe('bad-arg');
    expect((await d.peer.storage.log()).length).toBe(before);
  });
});
