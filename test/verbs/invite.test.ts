/**
 * Plan 2.1's third slice on one officer daemon: an invitation's share file, its answer, the
 * accepted invitee `admin` offers and `propose-admin --add` takes, and the task a change another
 * officer opened leaves this one. Upstream's answers are compared by the differential runner
 * (`test/diff/`), which runs one officer peer; a second officer's records here arrive in the
 * officer's store as a replica admits them, checked by the same validators.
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

import { bytesToHex, generateSigningKey, hexToBytes, signingPublicKey } from '@cosys/crypto';
import { PenLog, type Rec } from '@cosys/meta';
import { expect, test } from 'vitest';

import { MemoryHub } from '../../src/boxes/courier';
import { ADMIN, AUTHORITY, INVITATION, USER, USER_KEY, key } from '../../src/concepts';
import type { Answer, Reply } from '../../src/ctl/protocol';
import { runDaemon, type Daemon } from '../../src/daemon/main';
import { handle } from '../../src/daemon/peer';
import {
  currentAdmin,
  effectiveAtOf,
  officersOf,
  proposeRecords,
  type Policy,
  type RosterEntry,
} from '../../src/governance/admin';
import { KEY_LIFETIME_MS, MEMBER_KEY, userIdOf } from '../../src/governance/found';
import { answerRecord, inviteKeyPair } from '../../src/governance/invite';
import { record } from '../../src/records';
import { Signer, type Signed } from '../../src/signing';
import { validate } from '../../src/validation';
import { directoryOf } from '../../src/verbs/officer';

const RELAY = '/ip4/127.0.0.1/tcp/1/p2p/relaytest';

type Body = Readonly<Record<string, unknown>>;
const bodyOf = (r: Rec): Body => r.body as Body;

async function officer(dir: string): Promise<Daemon> {
  const hub = new MemoryHub();
  const d = await runDaemon(
    {
      role: 'officer',
      label: 'officer',
      party: 'cosys-invite',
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
const refusal = async (d: Daemon, verb: string, args: Answer): Promise<unknown> => {
  const reply = await call(d, verb, args);
  if (reply.body.ok) throw new Error(`${verb} answered ${JSON.stringify(reply.body.result)}`);
  return reply.body.error.code;
};

interface Scratch {
  readonly dir: string;
  readonly token: string;
  /** A path in a private directory, outside any repository, that no file has yet. */
  readonly share: (name: string) => string;
  readonly done: () => void;
}

function scratch(): Scratch {
  const root = mkdtempSync(join(tmpdir(), 'vt-invite-'));
  // Upstream writes a share only into a private directory named `secrets`.
  const outside = mkdtempSync(join(tmpdir(), 'vt-invite-share-'));
  const secrets = join(outside, 'secrets');
  mkdirSync(secrets, { mode: 0o700 });
  const token = join(root, 'a.token');
  writeFileSync(token, `${bytesToHex(new Uint8Array(32).fill(7))}\n`, { mode: 0o600 });
  chmodSync(token, 0o600);
  return {
    dir: join(root, 'run', 'cosys-invite', 'officer'),
    token,
    share: (name) => join(secrets, name),
    done: () => {
      rmSync(root, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    },
  };
}

/**
 * A record another replica wrote reaches this officer's store once its validators admit it. A new
 * user's own record comes with their key, which `by` gives.
 */
async function admit(d: Daemon, r: Signed, by?: Signer): Promise<void> {
  const held = PenLog.of(await d.peer.storage.log());
  const directory = directoryOf(held);
  if (by) directory.add(by.name, by.key, 'person');
  const v = validate(r, held, { concepts: d.peer.concepts, directory, adminDelayMs: 0 });
  if (v !== 'valid') throw new Error(`${r.concept}: ${JSON.stringify(v)}`);
  await d.peer.storage.append(r);
}

/** A second person on the network: their user record and key, signed by them. */
async function joinAs(d: Daemon, network: string, name: string): Promise<Signer> {
  const secret = generateSigningKey();
  const pub = bytesToHex(signingPublicKey(secret));
  const id = userIdOf(pub);
  const signer = new Signer(id, 'person', secret);
  const at = Date.now();
  const user = record({
    concept: key(USER),
    author: id,
    stamp: at,
    entity: `network/${network}/user/${id}`,
    body: { id, name, network },
  });
  await admit(d, signer.sign(user), signer);
  await admit(
    d,
    signer.sign(
      record({
        concept: key(USER_KEY),
        author: id,
        stamp: at,
        entity: `network/${network}/user/${id}/key/${pub}`,
        refs: [{ role: 'of', target: user.id }],
        body: { user: id, network, type: MEMBER_KEY, key: pub, expiration: at + KEY_LIFETIME_MS },
      }),
    ),
    signer,
  );
  return signer;
}

/** The invitation a share file names, as the store holds it. */
async function invitationOf(d: Daemon, shareFile: string): Promise<{ head: Rec; secret: string }> {
  const share = JSON.parse(readFileSync(shareFile, 'utf8')) as {
    invitePrivate: string;
    inviteKey: string;
  };
  const head = (await d.peer.storage.log())
    .filter((r) => r.concept === key(INVITATION) && bodyOf(r).inviteKey === share.inviteKey)
    .at(-1);
  if (!head) throw new Error('no invitation for the share');
  return { head, secret: share.invitePrivate };
}

test("an invitation's share opens once, and its acceptance is what admin offers and propose-admin adds", async () => {
  const s = scratch();
  const d = await officer(s.dir);
  try {
    const { networkHash: network } = await result(d, 'found', {
      name: 'River Town',
      tokenFile: s.token,
    });
    const net = { network };
    const log = await d.peer.storage.log();
    const networkId = String(bodyOf(log.find((r) => r.concept === 'network@1')!).id);

    // The founder's own invitation: written with two prompts, its secret only in the share.
    const before = d.peer.authPrompts;
    const own = s.share('own.share');
    expect(
      await result(d, 'invite-officer', {
        ...net,
        name: 'Asha Rai',
        title: 'Clerk',
        shareFile: own,
        tokenFile: s.token,
      }),
    ).toMatchObject({ shareFile: own, scopes: expect.any(Array), signatures: 1 });
    expect(d.peer.authPrompts - before).toBe(2);
    expect(statSync(own).mode & 0o777).toBe(0o600);
    const { secret } = await invitationOf(d, own);
    expect(JSON.stringify(await d.peer.storage.log())).not.toContain(secret);
    expect((await result(d, 'invites', net))['officer']).toEqual([
      { slot: expect.any(String), name: 'Asha Rai', title: '', answered: false },
    ]);

    // A share is created once, never over a file that is there.
    expect(
      await refusal(d, 'invite-officer', {
        ...net,
        name: 'Asha Rai',
        title: 'Clerk',
        shareFile: own,
        tokenFile: s.token,
      }),
    ).toBe('secret-file-exists');

    // Accepting needs no token and makes no prompt; a share answers once.
    const prompts = d.peer.authPrompts;
    expect(
      await result(d, 'accept-invite', { ...net, kind: 'officer', shareFile: own }),
    ).toMatchObject({ kind: 'officer', accepted: true });
    expect(d.peer.authPrompts).toBe(prompts);
    expect((await result(d, 'invites', net))['officer']).toEqual([]);
    expect(await refusal(d, 'accept-invite', { ...net, kind: 'officer', shareFile: own })).toBe(
      'already-answered',
    );
    // The founder is an officer already, so nobody is offered yet.
    expect((await result(d, 'admin', net))['invitees']).toEqual([]);

    // A second person accepts an invitation sent to them; their answer reaches this officer.
    const ben = await joinAs(d, networkId, 'Ben Ode');
    const theirs = s.share('ben.share');
    await result(d, 'invite-officer', {
      ...net,
      name: 'Benjamin Ode',
      title: 'Clerk',
      scopes: 'rn,rad',
      shareFile: theirs,
      tokenFile: s.token,
    });
    const invited = await invitationOf(d, theirs);
    const { signer: answerer } = inviteKeyPair(hexToBytes(invited.secret));
    await admit(d, answerer.sign(answerRecord(invited.head, ben.name, Date.now())));
    const ben8 = ben.name.slice(0, 8);
    expect((await result(d, 'admin', net))['invitees']).toEqual([
      { id8: ben8, name: 'Benjamin Ode' },
    ]);
    expect(await refusal(d, 'accept-invite', { ...net, kind: 'officer', shareFile: theirs })).toBe(
      'already-answered',
    );

    // Only an accepted invitee is added, under their own user record's name.
    expect(
      await refusal(d, 'propose-admin', {
        ...net,
        add: '0'.repeat(8),
        title: 'Clerk',
        tokenFile: s.token,
      }),
    ).toBe('invitee-unknown');
    expect(
      await result(d, 'propose-admin', {
        ...net,
        add: ben8,
        title: 'Clerk',
        scopes: 'rn,rad',
        delayMs: '0',
        tokenFile: s.token,
      }),
    ).toMatchObject({ outcome: 'promoted' });
    const admin = await result(d, 'admin', net);
    expect(admin['invitees']).toEqual([]);
    expect(admin['officers']).toContainEqual({
      id8: ben8,
      name: 'Ben Ode',
      title: 'Clerk',
      scopes: ['rad', 'rn'],
    });
  } finally {
    await d.stop('test');
    s.done();
  }
});

test('a change another officer opened is a task for this one until it reaches its threshold', async () => {
  const s = scratch();
  const d = await officer(s.dir);
  try {
    const { networkHash: network } = await result(d, 'found', {
      name: 'River Town',
      tokenFile: s.token,
    });
    const net = { network };
    const networkId = String(
      bodyOf((await d.peer.storage.log()).find((r) => r.concept === 'network@1')!).id,
    );
    const ben = await joinAs(d, networkId, 'Ben Ode');
    const shareFile = s.share('ben.share');
    await result(d, 'invite-officer', {
      ...net,
      name: 'Ben Ode',
      title: 'Clerk',
      shareFile,
      tokenFile: s.token,
    });
    const invited = await invitationOf(d, shareFile);
    await admit(
      d,
      inviteKeyPair(hexToBytes(invited.secret)).signer.sign(
        answerRecord(invited.head, ben.name, Date.now()),
      ),
    );
    const add = { add: ben.name.slice(0, 8), title: 'Clerk', delayMs: '0', tokenFile: s.token };
    await result(d, 'propose-admin', { ...net, ...add, threshold: 'rad=2' });
    expect(await result(d, 'tasks', net)).toMatchObject({ tasks: [], hidden: 0 });

    // Ben opens a change; it needs both rad holders, so it waits on this officer.
    const records = await d.peer.storage.log();
    const authority = records.find((r) => r.concept === key(AUTHORITY))!;
    const authorityId = String(bodyOf(authority).id);
    const current = currentAdmin(records, authorityId, Date.now())!;
    expect(current.concept).toBe(key(ADMIN));
    const names = new Map(
      records
        .filter((r) => r.concept === key(USER))
        .map((r) => [String(bodyOf(r).id), String(bodyOf(r).name)]),
    );
    const roster: RosterEntry[] = officersOf(records, current).map((o) => ({
      proposedName: names.get(String(bodyOf(o).user)) ?? '',
      user: String(bodyOf(o).user),
      title: 'Chair',
      scopes: bodyOf(o).scopes as string[],
    }));
    const at = Math.max(Date.now(), bodyOf(current).effectiveAt as number) + 1000;
    const { proposal, session } = proposeRecords({
      authority,
      current,
      roster,
      thresholds: bodyOf(current).thresholds as Policy[],
      effectiveAt: effectiveAtOf(at),
      by: ben.name,
      at,
    });
    await admit(d, ben.sign(proposal));
    await admit(d, ben.sign(session));
    const listed = await result(d, 'tasks', net);
    expect(listed).toMatchObject({
      tasks: [
        {
          key: expect.stringMatching(/^admin-[0-9a-f]{16}$/),
          signatureType: 'admin',
          threshold: 2,
          signatures: 1,
          openTasks: 1,
          reached: false,
        },
      ],
      deviceRequests: null,
      hidden: 0,
    });
    // The intake binding names the network's primary authority by its 8 hex.
    expect(
      (await result(d, 'tasks', { ...net, authority: authorityId.slice(0, 8) }))['deviceRequests'],
    ).toEqual([]);
    expect(await refusal(d, 'tasks', { ...net, authority: '0000000a' })).toBe('authority-mismatch');
    expect(await refusal(d, 'tasks', { ...net, authority: true })).toBe('authority-required');
  } finally {
    await d.stop('test');
    s.done();
  }
});

test('an authority invitation is answered without a user; a resend and a withdrawal stay drafts', async () => {
  const s = scratch();
  const d = await officer(s.dir);
  try {
    const { networkHash: network } = await result(d, 'found', {
      name: 'River Town',
      tokenFile: s.token,
    });
    const net = { network };

    // An authority invitation: its share has no title, and its acceptance names no one.
    const hill = s.share('hill.share');
    expect(
      await result(d, 'invite-authority', {
        ...net,
        name: 'Hill Town',
        shareFile: hill,
        tokenFile: s.token,
      }),
    ).toMatchObject({ shareFile: hill, signatures: 1 });
    const share = JSON.parse(readFileSync(hill, 'utf8')) as Record<string, unknown>;
    expect(Object.keys(share)).toEqual([
      'invitePrivate',
      'inviteKey',
      'inviteSignature',
      'expiration',
      'type',
      'name',
    ]);
    expect(await refusal(d, 'accept-invite', { ...net, kind: 'officer', shareFile: hill })).toBe(
      'wrong-type',
    );
    expect((await result(d, 'invites', net)).authority).toEqual([
      { name: 'Hill Town', answered: false, accepted: null },
    ]);
    expect(
      await result(d, 'accept-invite', { ...net, kind: 'authority', shareFile: hill }),
    ).toMatchObject({ kind: 'authority', accepted: true });
    expect((await result(d, 'invites', net)).authority).toEqual([
      { name: 'Hill Town', answered: true, accepted: true },
    ]);
    expect(await refusal(d, 'accept-invite', { ...net, kind: 'authority', shareFile: hill })).toBe(
      'already-answered',
    );

    // An officer invitation, resent and then withdrawn: both drafts, read back on this peer only.
    const asha = s.share('asha.share');
    await result(d, 'invite-officer', {
      ...net,
      name: 'Asha Rai',
      title: 'Clerk',
      shareFile: asha,
      tokenFile: s.token,
    });
    const slotOf = async (): Promise<string> =>
      String(((await result(d, 'invites', net)).officer as { slot: string }[])[0]!.slot);
    const first = await slotOf();
    expect(await refusal(d, 'resend-invite', { ...net, slot: first, tokenFile: s.token })).toBe(
      'bad-arg',
    );
    expect(await refusal(d, 'resend-invite', { ...net, slot: 'nosuchslot' })).toBe('slot-unknown');
    expect(await refusal(d, 'resend-invite', net)).toBe('slot-required');
    const shared = (await d.peer.storage.log()).length;
    const resent = await result(d, 'resend-invite', { ...net, slot: first });
    expect(resent).toMatchObject({ previous: first });
    expect(await slotOf()).toBe(resent.slot);
    expect((await d.peer.storage.log()).length).toBe(shared);
    expect(await result(d, 'cancel-invite', { ...net, slot: resent.slot })).toMatchObject({
      slot: resent.slot,
      cancelled: true,
    });
    expect((await result(d, 'invites', net)).officer).toEqual([]);
    expect(await refusal(d, 'cancel-invite', { ...net, slot: resent.slot })).toBe('slot-unknown');
    expect(await refusal(d, 'accept-invite', { ...net, kind: 'officer', shareFile: asha })).toBe(
      'no-longer-valid',
    );
    expect((await d.peer.storage.log()).length).toBe(shared);
  } finally {
    await d.stop('test');
    s.done();
  }
});

test("an authority's peers, pins and polling devices: records and their retractions", async () => {
  const s = scratch();
  const d = await officer(s.dir);
  try {
    const { networkHash: network } = await result(d, 'found', {
      name: 'River Town',
      tokenFile: s.token,
    });
    const net = { network };
    const { authorityId8 } = await result(d, 'authority-id', { networkHash: network });
    const authority = String(authorityId8);

    expect(await result(d, 'authorities', net)).toMatchObject({
      pinned: [],
      found: [{ id8: authority, name: expect.any(String) }],
      more: false,
    });
    await result(d, 'pin-authority', { ...net, authority });
    expect(((await result(d, 'authorities', net)).pinned as unknown[]).length).toBe(1);
    await result(d, 'unpin-authority', { ...net, authority });
    expect((await result(d, 'authorities', net)).pinned).toEqual([]);
    expect(await refusal(d, 'pin-authority', { ...net, authority: 'zzzzzzzz' })).toBe(
      'authority-unknown',
    );

    // A listed peer from a private file, then this daemon's own.
    const idFile = s.share('peer-id.txt');
    writeFileSync(idFile, '12D3KooWCosysVtAuthorityPeer0001\n', { mode: 0o600 });
    expect(
      await result(d, 'add-authority-peer', { ...net, peerIdFile: idFile, tokenFile: s.token }),
    ).toMatchObject({ added: 'Peer0001', signatures: 1 });
    expect(
      await refusal(d, 'add-authority-peer', { ...net, peerIdFile: idFile, tokenFile: s.token }),
    ).toBe('peer-duplicate');
    expect(await result(d, 'authority-peers', net)).toMatchObject({
      peers: [{ peer8: 'Peer0001', presence: 'unreachable' }],
      presence: 'none-reachable',
      selfListed: false,
    });
    expect((await result(d, 'served-authorities', net)).authorities).toEqual([
      { id8: authority, name: expect.any(String), serving: false },
    ]);
    await result(d, 'serve-authority', { ...net, authority, tokenFile: s.token });
    expect(await refusal(d, 'serve-authority', { ...net, authority, tokenFile: s.token })).toBe(
      'already-serving',
    );
    expect(await result(d, 'authority-peers', net)).toMatchObject({
      presence: 'present',
      selfListed: true,
    });
    await result(d, 'remove-authority-peer', {
      ...net,
      authorityPeer: 'Peer0001',
      tokenFile: s.token,
    });
    await result(d, 'unserve-authority', { ...net, authority, tokenFile: s.token });
    expect(await result(d, 'authority-peers', net)).toMatchObject({
      peers: [],
      presence: 'none-listed',
    });
    // Served again after a removal: the newest record stands.
    await result(d, 'serve-authority', { ...net, authority, tokenFile: s.token });
    expect((await result(d, 'authority-peers', net)).selfListed).toBe(true);

    // Polling devices: normalised hashes, a blank label is none.
    const upper = `A${'a'.repeat(63)}`;
    expect(
      await result(d, 'add-polling-device', {
        ...net,
        hash: upper,
        label: ' ',
        tokenFile: s.token,
      }),
    ).toMatchObject({ added: 'a'.repeat(64), label: null });
    expect(
      await refusal(d, 'add-polling-device', { ...net, hash: 'a'.repeat(64), tokenFile: s.token }),
    ).toBe('device-duplicate');
    expect((await result(d, 'polling-devices', net)).devices).toEqual([
      { hash: 'a'.repeat(64), label: null },
    ]);
    await result(d, 'remove-polling-device', { ...net, hash: upper, tokenFile: s.token });
    expect((await result(d, 'polling-devices', net)).devices).toEqual([]);
    expect(
      await refusal(d, 'remove-polling-device', { ...net, hash: upper, tokenFile: s.token }),
    ).toBe('device-unknown');
  } finally {
    await d.stop('test');
    s.done();
  }
});
