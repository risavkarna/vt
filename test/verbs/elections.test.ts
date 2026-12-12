/**
 * Plan 2.2's first slice on one officer daemon: `create-election` writes one election proposal that
 * a replica of the network validates, refuses in upstream's order, and `elections` reads it back as
 * current. The answers themselves are compared with upstream's by the differential runner
 * (`test/diff/`).
 */

import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { bytesToHex } from '@cosys/crypto';
import { PenLog } from '@cosys/meta';
import { expect, test } from 'vitest';

import { MemoryHub } from '../../src/boxes/courier';
import {
  BALLOT_PROPOSAL,
  ELECTION_PROPOSAL,
  REGISTRATION_FIELD,
  USER_KEY,
  authorityRegistry,
  key,
} from '../../src/concepts';
import type { Answer, Reply } from '../../src/ctl/protocol';
import { runDaemon, type Daemon } from '../../src/daemon/main';
import { handle } from '../../src/daemon/peer';
import {
  DEFAULT_QUESTIONS,
  cliTimeline,
  proposalRefusal,
  type ElectionProposalBody,
} from '../../src/election/setup';
import { Directory } from '../../src/signing';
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

async function founded(): Promise<{ d: Daemon; token: string; net: string; done: () => void }> {
  const root = mkdtempSync(join(tmpdir(), 'vt-elections-'));
  const token = join(root, 'a.token');
  writeFileSync(token, `${bytesToHex(new Uint8Array(32).fill(7))}\n`, { mode: 0o600 });
  chmodSync(token, 0o600);
  const d = await officer(join(root, 'run', 'cosys-officer', 'officer'));
  const net = String(
    (await result(d, 'found', { name: 'River Town', tokenFile: token })).networkHash,
  );
  return { d, token, net, done: () => rmSync(root, { recursive: true, force: true }) };
}

test('create-election writes one proposal a replica validates, and elections reads it as current', async () => {
  const { d, token, net, done } = await founded();
  try {
    const before = Date.now();
    const prompts = d.peer.authPrompts;
    const created = await result(d, 'create-election', {
      network: net,
      tokenFile: token,
      title: 'Board 2027',
      keyholders: 'kh-a,kh-b,kh-c',
      threshold: '2',
      leadMs: '90000',
      windowMs: '60000',
    });
    expect(created).toMatchObject({
      defaultQuestions: 'written',
      title: 'Board 2027',
      threshold: 2,
      seats: 3,
      leadMs: 90000,
      windowMs: 60000,
      belowProvenDefaults: true,
      electionCount: 1,
      signatures: 1,
    });
    // The token's preflight and the batch's one signature, as upstream counts them.
    expect(d.peer.authPrompts - prompts).toBe(2);
    // Voting starts the lead after now rounded up to a second; it closes six minutes after the window.
    const starts = Date.parse(String(created.votingStartsAt));
    expect(starts % 1000).toBe(0);
    expect(starts - before).toBeGreaterThanOrEqual(90_000);
    expect(Date.parse(String(created.closedAt)) - starts).toBe(60_000 + 6 * 60_000);

    const records = PenLog.of(await d.peer.storage.log()).records();
    const proposals = records.filter((r) => r.concept === key(ELECTION_PROPOSAL));
    expect(proposals).toHaveLength(1);
    // Upstream's eight default registration questions, each of the proposal.
    const questions = records.filter((r) => r.concept === key(REGISTRATION_FIELD));
    expect(questions.map((q) => (q.body as { fieldName: string }).fieldName).sort()).toEqual(
      DEFAULT_QUESTIONS.map((q) => q.fieldName).sort(),
    );
    expect(questions.every((q) => q.refs[0]?.target === proposals[0]?.id)).toBe(true);
    // A replica that holds the founding takes the proposal, knowing the officer only from its key.
    const k = records.find((r) => r.concept === key(USER_KEY));
    const dir = new Directory();
    dir.add(k?.author ?? '', String((k?.body as { key?: unknown }).key), 'person');
    const founding = PenLog.of(records.filter((r) => r.concept !== key(ELECTION_PROPOSAL)));
    expect(
      validate(proposals[0]!, founding, { concepts: authorityRegistry(), directory: dir }),
    ).toBe('valid');

    const read = await result(d, 'elections', { network: net });
    expect(read).toMatchObject({
      current: [
        { id: created.electionId, title: 'Board 2027', date: Date.parse(String(created.closedAt)) },
      ],
      proposed: [],
      history: [],
    });
  } finally {
    await d.stop('test');
    done();
  }
});

test("create-election refuses in upstream's order, and a refusal writes nothing", async () => {
  const { d, token, net, done } = await founded();
  try {
    const before = (await d.peer.storage.log()).length;
    const ok = { network: net, tokenFile: token };
    expect(await code(d, 'create-election', { ...ok, x: '1' })).toBe('bad-arg');
    expect(await code(d, 'create-election', { tokenFile: token })).toBe('network-required');
    expect(await code(d, 'create-election', { ...ok, title: 'é' })).toBe('title-invalid');
    expect(await code(d, 'create-election', { ...ok, threshold: 'two' })).toBe('threshold-invalid');
    expect(await code(d, 'create-election', { ...ok, type: 'secret' })).toBe('type-invalid');
    expect(await code(d, 'create-election', { ...ok, leadMs: '1000' })).toBe('lead-too-short');
    expect(await code(d, 'create-election', { ...ok, windowMs: 'x' })).toBe('window-invalid');
    expect(await code(d, 'create-election', { network: net })).toBe('token-absent');
    expect(await code(d, 'create-election', { ...ok, approvalToken: 'a' })).toBe('token-ambiguous');
    expect(await code(d, 'create-election', { network: net, tokenFile: 'a.token' })).toBe(
      'token-file-not-absolute',
    );
    expect(await code(d, 'create-election', { ...ok, network: 'f'.repeat(32) })).toBe(
      'network-unknown',
    );
    expect(await code(d, 'create-election', { ...ok, keyholders: 'kh-a,KH-A ' })).toBe(
      'duplicate-keyholder-name',
    );
    expect(await code(d, 'create-election', { ...ok, keyholders: 'kh-a' })).toBe(
      'too-few-keyholders',
    );
    expect(await code(d, 'create-election', { ...ok, threshold: '1' })).toBe('threshold-too-low');
    expect(await code(d, 'create-election', { ...ok, threshold: '3' })).toBe(
      'threshold-above-count',
    );
    expect(await code(d, 'create-election', { ...ok, keyholders: ' , ' })).toBe('no-keyholders');
    expect((await d.peer.storage.log()).length).toBe(before);
  } finally {
    await d.stop('test');
    done();
  }
});

test("the CLI timeline is upstream's, and a replica refuses a proposal whose events run out of order", () => {
  const { timeline, votingStarts, date } = cliTimeline(1_234, 90_000, 60_000);
  expect(timeline.registrationEnds).toBe(2_000 + 90_000 - 60_000);
  expect(timeline.ballotsFinal).toBe(timeline.registrationEnds);
  expect(votingStarts).toBe(92_000);
  expect(timeline.accruingVotes).toBe(152_000);
  expect(date).toBe(152_000 + 6 * 60_000);
  const body: ElectionProposalBody = {
    authority: 'a',
    election: 'election-1234',
    title: 'Board',
    type: 'o',
    date,
    revisionDeadline: votingStarts,
    ballotDeadline: votingStarts,
    keyholders: ['kh-a', 'kh-b'],
    threshold: 2,
    tags: [],
    instructions: '',
    timeline,
  };
  expect(proposalRefusal(body)).toBeNull();
  expect(
    proposalRefusal({ ...body, timeline: { ...timeline, hashingVotes: timeline.closed + 1 } }),
  ).toBe('its events run in order');
  expect(proposalRefusal({ ...body, ballotDeadline: date + 1 })).toBe(
    'its ballot deadline is on or before its date',
  );
});

test('ballot-submit locks a default ballot whose needle goes only to a 0600 file, at a ceb threshold of 1', async () => {
  const { d, token, net, done } = await founded();
  try {
    const { electionId } = await result(d, 'create-election', { network: net, tokenFile: token });
    const submitted = await result(d, 'ballot-submit', {
      network: net,
      election: electionId,
      tokenFile: token,
    });
    expect(submitted).toMatchObject({
      electionId,
      questions: 1,
      options: 2,
      locked: true,
      confirmed: false,
      ownTaskOpen: true,
      signatures: 0,
    });
    const file = String(submitted.needleFile);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const needle = readFileSync(file, 'utf8').trim();
    expect(needle).toMatch(/^vt-needle-[a-z0-9]{10}$/);
    // The needle is the first option's code in the ballot, and in no answer.
    const ballot = PenLog.of(await d.peer.storage.log())
      .records()
      .find((r) => r.concept === key(BALLOT_PROPOSAL));
    expect(JSON.stringify(ballot?.body)).toContain(needle);
    expect(JSON.stringify(submitted)).not.toContain(needle);
    // Upstream's refusals, in its order.
    const ok = { network: net, election: electionId, tokenFile: token };
    expect(await code(d, 'ballot-submit', { network: net, tokenFile: token })).toBe(
      'election-required',
    );
    expect(await code(d, 'ballot-submit', { ...ok, ballotId: 'a b' })).toBe('ballot-id-invalid');
    expect(await code(d, 'ballot-submit', { ...ok, ballotFile: 'b.json' })).toBe(
      'ballot-file-invalid',
    );
    expect(await code(d, 'ballot-submit', { ...ok, election: 'election-1' })).toBe(
      'election-unknown',
    );
    expect(await code(d, 'ballot-submit', { ...ok, ballotId: 'chair' })).toBe('answered');
    expect(await code(d, 'ballot-submit', { ...ok, ballotId: 'chair' })).toBe('needle-file-exists');
  } finally {
    await d.stop('test');
    done();
  }
});

test('election reads one election with its keyholders, timeline and each ballot locked for confirmation', async () => {
  const { d, token, net, done } = await founded();
  try {
    const { electionId } = await result(d, 'create-election', {
      network: net,
      tokenFile: token,
      keyholders: 'kh-a,kh-b,kh-c',
    });
    await result(d, 'ballot-submit', {
      network: net,
      election: electionId,
      tokenFile: token,
      ballotId: 'chair',
    });
    expect(await result(d, 'election', { network: net, election: electionId })).toMatchObject({
      electionId,
      title: 'vt-election',
      type: 'o',
      revision: 0,
      keyholders: ['kh-a', 'kh-b', 'kh-c'],
      keyholderThreshold: 2,
      ballots: [{ id: 'chair', locked: true, confirmed: false }],
    });
    expect(await code(d, 'election', { network: net })).toBe('election-required');
    expect(await code(d, 'election', { network: net, election: 'election-1' })).toBe(
      'election-unknown',
    );
  } finally {
    await d.stop('test');
    done();
  }
});

test('certifications reads none before the daemon counts', async () => {
  const { d, token, net, done } = await founded();
  try {
    const { electionId } = await result(d, 'create-election', { network: net, tokenFile: token });
    expect(await result(d, 'certifications', { network: net, election: electionId })).toMatchObject(
      { electionId, certifications: [] },
    );
    expect(await code(d, 'certifications', { network: net })).toBe('election-required');
    expect(await code(d, 'certifications', { network: net, election: 'election-1' })).toBe(
      'election-unknown',
    );
  } finally {
    await d.stop('test');
    done();
  }
});

test('keyholder-policy and revise-election write private drafts that only this officer reads', async () => {
  const { d, token, net, done } = await founded();
  try {
    const { electionId } = await result(d, 'create-election', { network: net, tokenFile: token });
    const before = (await d.peer.storage.log()).length;
    expect(
      await result(d, 'keyholder-policy', { network: net, election: electionId }),
    ).toMatchObject({
      mode: 'read',
      electionId,
      revision: 0,
      threshold: 2,
      seats: 2,
      invitedSeats: 0,
    });
    expect(
      await result(d, 'keyholder-policy', { check: true, keyholders: 'kh-a,kh-b', threshold: '2' }),
    ).toMatchObject({ mode: 'check', seats: 2, threshold: 2 });
    expect(
      await code(d, 'keyholder-policy', { check: true, keyholders: 'kh-a,KH-A', threshold: '2' }),
    ).toBe('duplicate-keyholder-name');
    expect(
      await code(d, 'keyholder-policy', { network: net, election: electionId, tokenFile: token }),
    ).toBe('bad-arg');
    expect(
      await result(d, 'keyholder-policy', {
        network: net,
        election: electionId,
        keyholders: 'kh-a,kh-b,kh-c',
        threshold: '3',
      }),
    ).toMatchObject({ mode: 'propose', electionId, proposedRevision: 1, threshold: 3, seats: 3 });

    const root = join(d.peer.secretsDir, '..');
    const file = join(root, 'revision.json');
    writeFileSync(file, JSON.stringify({ tags: ['revised'], threshold: 2 }), { mode: 0o600 });
    expect(
      await result(d, 'revise-election', {
        network: net,
        election: electionId,
        revisionFile: file,
      }),
    ).toMatchObject({ electionId, proposedRevision: 1, fields: ['threshold', 'tags'] });
    expect(
      await code(d, 'revise-election', {
        network: net,
        election: electionId,
        revisionFile: 'r.json',
      }),
    ).toBe('secret-path-relative');
    writeFileSync(file, JSON.stringify({ timeline: { closed: 1 } }), { mode: 0o600 });
    expect(
      await code(d, 'revise-election', { network: net, election: electionId, revisionFile: file }),
    ).toBe('timeline-order');

    // Nothing reached the shared store; the officer's own read lists the latest draft, unsigned.
    expect((await d.peer.storage.log()).length).toBe(before);
    expect((await d.peer.drafts.log()).length).toBe(2);
    expect((await result(d, 'elections', { network: net })).proposed).toEqual([
      { id: electionId, revision: 1, signers: 0 },
    ]);
  } finally {
    await d.stop('test');
    done();
  }
});

test('withdraw-ballot unlocks the submitter’s ballot as a draft, and is a no-op after', async () => {
  const { d, token, net, done } = await founded();
  try {
    const { electionId } = await result(d, 'create-election', { network: net, tokenFile: token });
    await result(d, 'ballot-submit', {
      network: net,
      election: electionId,
      tokenFile: token,
      ballotId: 'chair',
    });
    const args = { network: net, election: electionId, ballot: 'chair' };
    expect(await result(d, 'withdraw-ballot', args)).toMatchObject({
      electionId,
      ballotId: 'chair',
      locked: false,
      confirmed: false,
    });
    expect(await result(d, 'withdraw-ballot', args)).toMatchObject({ locked: false });
    expect(await result(d, 'withdraw-ballot', { ...args, ballot: 'nope' })).toMatchObject({
      locked: false,
      confirmed: false,
    });
    expect(await code(d, 'withdraw-ballot', { ...args, ballot: 'bad id' })).toBe('ballot-required');
    expect((await d.peer.drafts.log()).length).toBe(1);
    expect((await result(d, 'election', { network: net, election: electionId })).ballots).toEqual([
      { id: 'chair', locked: false, confirmed: false },
    ]);
  } finally {
    await d.stop('test');
    done();
  }
});

test('tasks lists the submitter’s confirmation task, and task-sign confirms the ballot with a session', async () => {
  const { d, token, net, done } = await founded();
  try {
    const { electionId } = await result(d, 'create-election', { network: net, tokenFile: token });
    await result(d, 'ballot-submit', {
      network: net,
      election: electionId,
      tokenFile: token,
      ballotId: 'chair',
    });
    const listed = (await result(d, 'tasks', { network: net })) as {
      tasks: { key: string }[];
    };
    expect(listed).toMatchObject({
      tasks: [
        { signatureType: 'ballot', threshold: 1, signatures: 0, openTasks: 1, reached: false },
      ],
      deviceRequests: null,
      hidden: 0,
    });
    const ballot = { network: net, election: electionId, ballot: 'chair' };
    expect(await code(d, 'task-sign', { ...ballot, reject: true, tokenFile: token })).toBe(
      'bad-arg',
    );
    expect(await code(d, 'task-sign', ballot)).toBe('token-absent');
    expect(await code(d, 'task-sign', { ...ballot, ballot: 'nope', tokenFile: token })).toBe(
      'no-task',
    );
    expect(await result(d, 'task-sign', { ...ballot, tokenFile: token })).toMatchObject({
      electionId,
      ballotId: 'chair',
      accepted: true,
      confirmed: true,
      signatures: 1,
    });
    expect((await result(d, 'election', { network: net, election: electionId })).ballots).toEqual([
      { id: 'chair', locked: false, confirmed: true },
    ]);
    expect((await result(d, 'tasks', { network: net })).tasks).toEqual([]);
    expect(
      await code(d, 'task-sign', { network: net, task: listed.tasks[0]!.key, tokenFile: token }),
    ).toBe('no-task');
    // The signature is a shared record a replica validates.
    const session = (await d.peer.storage.log()).find((r) => r.concept === 'signing_session@1');
    expect(session).toBeDefined();
  } finally {
    await d.stop('test');
    done();
  }
});

test('task-sign --reject closes the task as a private draft, signing nothing', async () => {
  const { d, token, net, done } = await founded();
  try {
    const { electionId } = await result(d, 'create-election', { network: net, tokenFile: token });
    await result(d, 'ballot-submit', {
      network: net,
      election: electionId,
      tokenFile: token,
      ballotId: 'chair',
    });
    const before = (await d.peer.storage.log()).length;
    expect(
      await result(d, 'task-sign', {
        network: net,
        election: electionId,
        ballot: 'chair',
        reject: true,
      }),
    ).toMatchObject({ accepted: false, confirmed: false, signatures: 0, digestMs: null });
    expect((await d.peer.storage.log()).length).toBe(before);
    expect((await result(d, 'election', { network: net, election: electionId })).ballots).toEqual([
      { id: 'chair', locked: false, confirmed: false },
    ]);
  } finally {
    await d.stop('test');
    done();
  }
});

test('invite-keyholder writes a seat invitation a replica validates, and the share only to a 0600 file', async () => {
  const { d, token, net, done } = await founded();
  try {
    const { electionId } = await result(d, 'create-election', { network: net, tokenFile: token });
    expect(await code(d, 'invite-keyholder', { network: net, election: electionId })).toBe(
      'name-required',
    );
    expect(
      await code(d, 'invite-keyholder', {
        network: net,
        election: electionId,
        name: 'kh-a',
        expiryHours: '5',
      }),
    ).toBe('expiry-not-preset');
    expect(
      await code(d, 'invite-keyholder', { network: net, election: electionId, name: 'kh-a' }),
    ).toBe('token-absent');
    const before = (await d.peer.storage.log()).length;
    const answer = await result(d, 'invite-keyholder', {
      network: net,
      election: electionId,
      name: 'kh-a',
      tokenFile: token,
    });
    expect(answer).toMatchObject({
      electionId,
      name: 'kh-a',
      expiryHours: 24,
      invitedSeats: 1,
      signatures: 1,
    });
    const file = String(answer.shareFile);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const share = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    expect(share).toMatchObject({ type: 'k', name: 'kh-a' });
    expect(String(share.inviteKey).endsWith(String(answer.inviteKey8))).toBe(true);
    const log = await d.peer.storage.log();
    expect(log.length).toBe(before + 1);
    const seat = log.at(-1)!;
    expect(JSON.stringify(seat.body)).not.toContain(String(share.invitePrivate));
    const replica = PenLog.of(log.slice(0, -1));
    const k = log.find((r) => r.concept === key(USER_KEY));
    const directory = new Directory();
    directory.add(k?.author ?? '', String((k?.body as { key?: unknown }).key), 'person');
    expect(validate(seat, replica, { concepts: authorityRegistry(), directory })).toBe('valid');
    expect(
      await result(d, 'keyholder-policy', { network: net, election: electionId }),
    ).toMatchObject({ invitedSeats: 1 });
    expect(
      await code(d, 'invite-keyholder', {
        network: net,
        election: electionId,
        name: 'kh-a',
        tokenFile: token,
      }),
    ).toBe('share-file-exists');
  } finally {
    await d.stop('test');
    done();
  }
});
