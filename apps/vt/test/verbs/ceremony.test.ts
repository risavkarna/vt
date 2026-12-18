/**
 * The registration ceremony's first half (track 3): a voter's `register` and `stage-association`
 * deposit signed requests in the officer's mailbox, sealed to the officer's intake key, and the
 * officer's `peer-sync` takes them in through the arrival door. The officer reads them back; only
 * the officer's intake key opens the answers, and a request whose author is not its key's user is
 * refused.
 */

import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { bytesToHex } from '@cosys/crypto';
import { PenLog, type Rec } from '@cosys/meta';
import { expect, test } from 'vitest';

import { MemoryHub } from '../../src/boxes/courier';
import type { Answer, Reply } from '../../src/ctl/protocol';
import { runDaemon, type Daemon } from '../../src/daemon/main';
import { handle } from '../../src/daemon/peer';
import {
  isCeremonyRequest,
  openEnvelope,
  type CeremonyRequestBody,
} from '../../src/election/ceremony';
import { IntakeKeys } from '../../src/intake-keys';
import { record } from '../../src/records';

const RELAY = '/ip4/127.0.0.1/tcp/1/p2p/relaytest';

async function daemon(hub: MemoryHub, role: 'officer' | 'voter', dir: string): Promise<Daemon> {
  const d = await runDaemon(
    {
      role,
      label: role === 'officer' ? 'officer' : 'v1',
      party: 'cosys-ceremony',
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
      relays: [RELAY],
    },
  );
  if (!d) throw new Error(`the ${role} did not boot`);
  return d;
}

const call = (d: Daemon, verb: string, args: Answer = {}): Promise<Reply> =>
  handle(d.peer, d.registry, d.peer.info.role, verb, args);
const result = async (d: Daemon, verb: string, args: Answer = {}): Promise<Answer> => {
  const reply = await call(d, verb, args);
  if (!reply.body.ok) throw new Error(`${verb}: ${JSON.stringify(reply.body.error)}`);
  return reply.body.result;
};
const code = async (d: Daemon, verb: string, args: Answer): Promise<unknown> => {
  const reply = await call(d, verb, args);
  return reply.body.ok ? 'answered' : (reply.body.error as { code?: unknown }).code;
};
const privately = (path: string, text: string): string => {
  writeFileSync(path, `${text}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
  return path;
};

test('a voter registers through the officer, sealed, and the officer decides it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'vt-ceremony-'));
  const secrets = join(root, 'secrets');
  mkdirSync(secrets, { mode: 0o700 });
  const token = privately(join(root, 'a.token'), bytesToHex(new Uint8Array(32).fill(7)));
  const voterToken = privately(join(root, 'v.token'), bytesToHex(new Uint8Array(32).fill(9)));
  const hub = new MemoryHub();
  const officer = await daemon(hub, 'officer', join(root, 'officer'));
  const voter = await daemon(hub, 'voter', join(root, 'v1'));
  try {
    const network = String(
      (await result(officer, 'found', { name: 'River Town', tokenFile: token })).networkHash,
    );
    const authority = String(
      (await result(officer, 'authority-id', { networkHash: network })).authorityId8,
    );
    const election = String(
      (await result(officer, 'create-election', { network, tokenFile: token })).electionId,
    );
    const at = { network, authority };
    await result(officer, 'enable-intake', { ...at, tokenFile: token });
    const codeFile = join(secrets, 'code');
    await result(officer, 'mint', {
      networkHash: network,
      codeFile,
      fingerprintFile: join(secrets, 'fp'),
    });
    await result(voter, 'join', { codeFile, tokenFile: voterToken });

    expect(await result(voter, 'read-decision', { network })).toMatchObject({
      attempt: 'none',
      status: 'notRegistered',
    });
    expect(await code(voter, 'stage-association', { network, tokenFile: voterToken })).toBe(
      'no-attempt',
    );
    const names = privately(
      join(secrets, 'names.json'),
      JSON.stringify({ firstName: 'Bimal', lastName: 'Thapa' }),
    );
    expect(
      await code(voter, 'register', { network, registrantFile: names, tokenFile: voterToken }),
    ).toBe('missing-required-fields');
    const full = privately(
      join(secrets, 'full.json'),
      JSON.stringify({
        firstName: 'Asha',
        lastName: 'Rai',
        dob: '1990-01-01',
        email: 'asha@example.org',
        phone: '9800000000',
        addressLine1: 'Ward 4',
      }),
    );
    const reg = await result(voter, 'register', {
      network,
      registrantFile: full,
      election,
      tokenFile: voterToken,
    });
    expect(reg).toMatchObject({ electionId: election, milestone: 'registration-staged', steps: 6 });
    expect(
      await result(voter, 'register', { network, registrantFile: full, tokenFile: voterToken }),
    ).toMatchObject({ alreadyStaged: true, registrantId: reg.registrantId });
    const staged = await result(voter, 'stage-association', { network, tokenFile: voterToken });
    expect(staged).toMatchObject({ registrantId: reg.registrantId, steps: 8 });

    // Nothing reaches the officer's store before its sync.
    expect((await result(officer, 'registrations', at)).rows).toEqual([]);
    // A request whose author is not its key's user is refused at the door.
    const theirs = PenLog.of(await voter.peer.storage.log())
      .records()
      .find(isCeremonyRequest) as Rec<CeremonyRequestBody>;
    const forged = { ...record({ ...theirs, author: 'f'.repeat(32) }), sig: 'x' } as Rec;
    await voter.peer.courier.deposit(officer.peer.courier.party, forged);

    const sync = await result(officer, 'peer-sync', at);
    expect(sync).toMatchObject({ imported: 2, pending: 0, errors: 1, refusals: [] });
    expect(await result(officer, 'peer-sync', at)).toMatchObject({ imported: 0, errors: 0 });
    const regs = await result(officer, 'registrations', { ...at, detail: 'true' });
    expect(regs).toMatchObject({
      intake: 'enabled',
      counts: { pending: 1 },
      rows: [
        {
          requestId: reg.registrantId,
          status: 'p',
          issuerType: 'registrant',
          payloadAccess: 'opened',
          blockers: [],
        },
      ],
    });
    expect(await result(officer, 'association-requests', at)).toMatchObject({
      requests: [{ requestId: staged.associationRequestId, registrantId: reg.registrantId }],
    });

    // The officer's store holds the answers only sealed; its intake key opens them.
    const held = PenLog.of(await officer.peer.storage.log());
    const request = held.records().find(isCeremonyRequest) as Rec<CeremonyRequestBody>;
    expect(JSON.stringify(held.records())).not.toContain('asha@example.org');
    const secret = new IntakeKeys(officer.peer.vault.dir).secretFor(request.body.sealedTo);
    const opened = openEnvelope(secret as Uint8Array, request.body.envelope);
    expect(JSON.parse(new TextDecoder().decode(opened as Uint8Array))).toMatchObject({
      public: { firstName: 'Asha', lastName: 'Rai' },
      privateDetails: expect.arrayContaining([{ name: 'email', value: 'asha@example.org' }]),
    });

    // The officer approves; its next sync challenges the device, and refuses its token attestation.
    expect(
      await code(officer, 'approve', {
        ...at,
        request: reg.registrantId,
        checklist: 'id,none',
        tokenFile: token,
      }),
    ).toBe('checklist-incomplete');
    expect(
      await code(officer, 'approve', { ...at, request: reg.registrantId, checklist: 'id' }),
    ).toBe('token-absent');
    const approved = await result(officer, 'approve', {
      ...at,
      request: reg.registrantId,
      checklist: 'roll,id',
      tokenFile: token,
    });
    expect(approved).toMatchObject({ requestId: reg.registrantId, published: 'published' });
    expect(
      await code(officer, 'approve', {
        ...at,
        request: reg.registrantId,
        checklist: 'id',
        tokenFile: token,
      }),
    ).toBe('blocked');
    expect(await result(voter, 'read-decision', { network })).toMatchObject({
      registrationDecision: 'a',
      associationDecision: 'none',
      status: 'pending',
    });
    expect(
      await code(voter, 'answer-challenge', { network, tokenFile: voterToken, waitMs: '1000' }),
    ).toBe('wait-timeout');
    expect(await result(officer, 'peer-sync', at)).toMatchObject({
      challenges: 0,
      signingRefused: 1,
    });
    expect(await result(officer, 'peer-sync', { ...at, tokenFile: token })).toMatchObject({
      challenges: 1,
      signingRefused: 0,
    });
    expect(await result(voter, 'read-decision', { network, waitFor: 'challenge' })).toMatchObject({
      associationDecision: 'c',
    });
    expect(
      await result(voter, 'answer-challenge', { network, tokenFile: voterToken }),
    ).toMatchObject({ outcome: 'answered', challengeStatus: 'c', steps: 10 });
    expect(await code(voter, 'answer-challenge', { network, tokenFile: voterToken })).toBe(
      'no-attempt',
    );
    expect(await result(officer, 'peer-sync', { ...at, tokenFile: token })).toMatchObject({
      imported: 1,
      attestation: { token: { accepted: 0, refused: 1 } },
      refusals: ['token-attestation-refused'],
    });
    expect(await result(officer, 'association-requests', at)).toMatchObject({
      requests: [{ status: 'r' }],
    });
    expect(await result(voter, 'read-decision', { network })).toMatchObject({
      registrationDecision: 'a',
      associationDecision: 'r',
      status: 'pending',
    });

    // A second attempt, refused: the reason stays with the officer, only its digest is shared.
    const again = await result(voter, 'register', {
      network,
      registrantFile: full,
      tokenFile: voterToken,
    });
    expect(again.registrantId).not.toBe(reg.registrantId);
    await result(officer, 'peer-sync', at);
    const reason = privately(join(secrets, 'reason.txt'), 'Asha Rai is already on the roll');
    expect(
      await code(officer, 'refuse', {
        ...at,
        request: again.registrantId,
        checklist: 'none',
        tokenFile: token,
      }),
    ).toBe('reason-required');
    expect(
      await result(officer, 'refuse', {
        ...at,
        request: again.registrantId,
        checklist: 'none',
        reasonFile: reason,
        tokenFile: token,
      }),
    ).toMatchObject({ published: 'published', taskClose: 'closed' });
    expect(JSON.stringify(await officer.peer.storage.log())).not.toContain('already on the roll');
    // Upstream flags a request when another of the same voter's was refused.
    const rows = (await result(officer, 'registrations', at)).rows as Answer[];
    expect(rows.map((r) => [r.status, r.hasPriorRejections])).toEqual([
      ['a', true],
      ['r', false],
    ]);
    expect(
      await code(voter, 'answer-challenge', { network, tokenFile: voterToken, waitMs: '1000' }),
    ).toBe('registration-closed');
    expect(await code(voter, 'stage-association', { network, tokenFile: voterToken })).toBe(
      'no-attempt',
    );
    // The approval enacted one registrant; a lifecycle action supersedes it.
    const roster = await result(officer, 'registrants', at);
    expect(roster).toMatchObject({
      rows: [{ registrantId: reg.registrantId, status: 'a', firstName: 'Asha', lastName: 'Rai' }],
      total: 1,
    });
    const registrant = { ...at, registrant: reg.registrantId };
    expect(await result(officer, 'registrant', { ...registrant, tier: 'public' })).toMatchObject({
      actions: ['renew', 'suspend', 'revoke'],
      public: { firstName: 'Asha', extraFields: {} },
    });
    expect(
      await result(officer, 'set-registrant-status', {
        ...registrant,
        action: 'suspend',
        tokenFile: token,
      }),
    ).toMatchObject({ status: 's' });
    expect(
      await code(officer, 'set-registrant-status', {
        ...registrant,
        action: 'suspend',
        tokenFile: token,
      }),
    ).toBe('no-op-transition');
    expect((await result(officer, 'registrants', { ...at, status: 's' })).rows).toHaveLength(1);
    // The private tier goes only to a 0600 file, and the store still holds no answer.
    const outFile = join(officer.peer.secretsDir, 'private.json');
    mkdirSync(officer.peer.secretsDir, { recursive: true, mode: 0o700 });
    expect(
      await result(officer, 'registrant', { ...registrant, tier: 'private', outFile }),
    ).toMatchObject({ present: true, fieldsRecorded: 4 });
    expect(statSync(outFile).mode & 0o777).toBe(0o600);
    expect(readFileSync(outFile, 'utf8')).toContain('asha@example.org');
    expect(JSON.stringify(await officer.peer.storage.log())).not.toContain('asha@example.org');
  } finally {
    await voter.stop('test');
    await officer.stop('test');
    rmSync(root, { recursive: true, force: true });
  }
});

test('an association request synced after its registration request still passes the door', async () => {
  const root = mkdtempSync(join(tmpdir(), 'vt-ceremony-'));
  const secrets = join(root, 'secrets');
  mkdirSync(secrets, { mode: 0o700 });
  const token = privately(join(root, 'a.token'), bytesToHex(new Uint8Array(32).fill(7)));
  const voterToken = privately(join(root, 'v.token'), bytesToHex(new Uint8Array(32).fill(9)));
  const hub = new MemoryHub();
  const officer = await daemon(hub, 'officer', join(root, 'officer'));
  const voter = await daemon(hub, 'voter', join(root, 'v1'));
  try {
    const network = String(
      (await result(officer, 'found', { name: 'River Town', tokenFile: token })).networkHash,
    );
    const authority = String(
      (await result(officer, 'authority-id', { networkHash: network })).authorityId8,
    );
    const election = String(
      (await result(officer, 'create-election', { network, tokenFile: token })).electionId,
    );
    const at = { network, authority };
    await result(officer, 'enable-intake', { ...at, tokenFile: token });
    const codeFile = join(secrets, 'code');
    await result(officer, 'mint', {
      networkHash: network,
      codeFile,
      fingerprintFile: join(secrets, 'fp'),
    });
    await result(voter, 'join', { codeFile, tokenFile: voterToken });
    const full = privately(
      join(secrets, 'full.json'),
      JSON.stringify({
        firstName: 'Asha',
        lastName: 'Rai',
        dob: '1990-01-01',
        email: 'asha@example.org',
        phone: '9800000000',
        addressLine1: 'Ward 4',
      }),
    );
    await result(voter, 'register', {
      network,
      registrantFile: full,
      election,
      tokenFile: voterToken,
    });
    // The registration request arrives alone; its key is then held, not arriving.
    expect(await result(officer, 'peer-sync', at)).toMatchObject({ imported: 1, errors: 0 });
    await result(voter, 'stage-association', { network, tokenFile: voterToken });
    expect(await result(officer, 'peer-sync', at)).toMatchObject({
      imported: 1,
      pending: 0,
      errors: 0,
    });
  } finally {
    await voter.stop('test');
    await officer.stop('test');
    rmSync(root, { recursive: true, force: true });
  }
});

test('two syncs at once take one voter’s requests in turn, refusing neither', async () => {
  // An officer with two voters in flight runs two syncs at once. Here the first takes the
  // registration request from the mailbox and stores it slowly, and the second takes the same
  // voter's association request. Run together, the second read the index before the first stored
  // the voter's key and refused the request for good (2026-12-18); in turn, it passes.
  const root = mkdtempSync(join(tmpdir(), 'vt-ceremony-'));
  const secrets = join(root, 'secrets');
  mkdirSync(secrets, { mode: 0o700 });
  const token = privately(join(root, 'a.token'), bytesToHex(new Uint8Array(32).fill(7)));
  const voterToken = privately(join(root, 'v.token'), bytesToHex(new Uint8Array(32).fill(9)));
  const hub = new MemoryHub();
  const officer = await daemon(hub, 'officer', join(root, 'officer'));
  const voter = await daemon(hub, 'voter', join(root, 'v1'));
  try {
    const network = String(
      (await result(officer, 'found', { name: 'River Town', tokenFile: token })).networkHash,
    );
    const authority = String(
      (await result(officer, 'authority-id', { networkHash: network })).authorityId8,
    );
    const election = String(
      (await result(officer, 'create-election', { network, tokenFile: token })).electionId,
    );
    const at = { network, authority };
    await result(officer, 'enable-intake', { ...at, tokenFile: token });
    const codeFile = join(secrets, 'code');
    await result(officer, 'mint', {
      networkHash: network,
      codeFile,
      fingerprintFile: join(secrets, 'fp'),
    });
    await result(voter, 'join', { codeFile, tokenFile: voterToken });
    const full = privately(
      join(secrets, 'full.json'),
      JSON.stringify({
        firstName: 'Asha',
        lastName: 'Rai',
        dob: '1990-01-01',
        email: 'asha@example.org',
        phone: '9800000000',
        addressLine1: 'Ward 4',
      }),
    );
    await result(voter, 'register', {
      network,
      registrantFile: full,
      election,
      tokenFile: voterToken,
    });
    await result(voter, 'stage-association', { network, tokenFile: voterToken });
    // The mailbox hands the registration request to the first sync and the rest to the second, and
    // the store takes the registration request slowly.
    const courier = officer.peer.courier as { collect: () => Promise<readonly Rec[]> };
    const collect = courier.collect.bind(courier);
    let later: readonly Rec[] = [];
    let calls = 0;
    courier.collect = async () => {
      calls += 1;
      if (calls === 1) {
        const all = await collect();
        later = all.filter((r) => r.concept !== 'registration_request@1');
        return all.filter((r) => r.concept === 'registration_request@1');
      }
      return [...later, ...(await collect())];
    };
    const storage = officer.peer.storage as { append: (r: Rec) => Promise<unknown> };
    const append = storage.append.bind(storage);
    storage.append = async (r) => {
      if (r.concept === 'registration_request@1') await new Promise((ok) => setTimeout(ok, 50));
      return append(r);
    };
    await Promise.all([result(officer, 'peer-sync', at), result(officer, 'peer-sync', at)]);
    expect(await officer.peer.storage.quarantined()).toEqual([]);
    const log = PenLog.of(await officer.peer.storage.log());
    expect(log.records().some((r) => r.concept === 'association_request@1')).toBe(true);
  } finally {
    await voter.stop('test');
    await officer.stop('test');
    rmSync(root, { recursive: true, force: true });
  }
});
