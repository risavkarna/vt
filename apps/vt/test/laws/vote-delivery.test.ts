/**
 * What a voter is told about its vote, on real daemons over one courier hub (ADR-0005, amendment of
 * 2026-12-28): `sent` only when an officer holds the vote, `counted` only when its block counts, a
 * block delivered by any member, and a voter whose block is lost pooling again.
 *
 * One officer, two keyholders and seven registered voters are set up once, and each test has
 * some of them send under one fault. The election's lead is 90 s at the least, so the clock is
 * moved past it: `Date.now` runs on, from a later start.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { bytesToHex } from '@cosys/crypto';
import { PenLog, type Rec } from '@cosys/meta';
import { afterAll, afterEach, beforeAll, expect, vi } from 'vitest';

import { MemoryHub, type CourierBox } from '../../src/boxes/courier';
import { bundleRecords } from '../../src/bundles';
import { runCli, type Caller } from '../../src/cli/cli';
import { VOTE_BLOCK, VOTE_BLOCK_VOTER, WITNESS_STAMP, key } from '../../src/concepts';
import type { Role } from '../../src/ctl/protocol';
import { runDaemon, type Daemon } from '../../src/daemon/main';
import { handle } from '../../src/daemon/peer';
import type { BlockBody } from '../../src/election/count';
import { judgeBlocks } from '../../src/election/countable';
import { electionIn } from '../../src/election/election';
import { keeps } from '../support/law';

type Answer = Record<string, unknown>;

const RELAY = '/ip4/127.0.0.1/tcp/1/p2p/relaytest';
const LEAD_MS = 90_000;
const realNow = Date.now.bind(Date);
let ahead = 0;

const root = mkdtempSync(join(tmpdir(), 'vt-delivery-'));
const hub = new MemoryHub();
const daemons = new Map<string, Daemon>();
/** What a party's courier loses on the way out, alone or in a bundle: `true` drops it. */
const loses = new Map<string, (r: Rec) => boolean>();
/** What a party's courier says it delivered and did not: the rest of a bundle still arrives. */
const swallows = new Map<string, (r: Rec) => boolean>();
let net: string[] = [];
let at: string[] = [];
let electionId = '';

const dirOf = (label: string): string => join(root, label);
const call: Caller = async (dir, role, verb, args) => {
  const d = daemons.get(dir);
  if (!d) throw new Error(`no daemon at ${dir}`);
  return handle(d.peer, d.registry, role, verb, args);
};

async function boot(role: Role, label: string): Promise<void> {
  const d = await runDaemon(
    {
      role,
      label,
      party: 'cosys-delivery',
      peerDir: dirOf(label),
      relayEnv: join(root, 'relay.env'),
      posture: 'test',
      acceptTokenAttestations: true,
      relayReadyMs: 5000,
    },
    {
      out: () => {},
      exit: () => {},
      relays: [RELAY],
      courier: (party: string, on: (r: Rec) => void | Promise<void>): CourierBox => {
        const c = hub.join(party, on);
        const kept = (r: Rec): Rec | null => {
          const drop = swallows.get(label);
          if (!drop) return r;
          const records = bundleRecords(r);
          if (!records) return drop(r) ? null : r;
          return {
            ...r,
            body: { ...(r.body as object), records: records.filter((x) => !drop(x)) },
          };
        };
        const lost = (r: Rec): boolean =>
          (bundleRecords(r) ?? [r]).some((x) => loses.get(label)?.(x) ?? false);
        return {
          party: c.party,
          status: () => c.status(),
          reachable: (to) => c.reachable(to),
          collect: () => c.collect(),
          close: () => c.close(),
          send: async (to, r) => {
            if (lost(r)) return 'unreachable';
            const left = kept(r);
            return left === null ? 'delivered' : c.send(to, left);
          },
          deposit: async (to, r) => (lost(r) ? { refused: 'mailbox-full' } : c.deposit(to, r)),
        };
      },
    },
  );
  if (!d) throw new Error(`${label} did not boot`);
  daemons.set(dirOf(label), d);
}

async function cli(role: Role, label: string, verb: string, ...flags: string[]): Promise<Answer> {
  let out = '';
  let err = '';
  const exit = await runCli(
    [role, verb, '--peer', dirOf(label), ...flags, '--json'],
    { out: (t) => void (out += t), err: (t) => void (err += t) },
    { call },
  );
  if (exit !== 0) throw new Error(`${label} ${verb}: ${err.trim()} ${out.trim()}`);
  return ((JSON.parse(out.trim().split('\n').pop() ?? '{}') as { result?: Answer }).result ??
    {}) as Answer;
}

const file = (name: string, text: string): string => {
  const path = join(root, 'secrets', name);
  writeFileSync(path, `${text}\n`, { mode: 0o600 });
  return path;
};
const FILL: Record<string, number> = {
  officer: 7,
  kh: 5,
  v1: 21,
  v2: 22,
  v3: 23,
  v4: 24,
  v5: 25,
  v6: 26,
  v7: 27,
};
const token = (label: string): string[] => [
  '--token-file',
  file(`${label}.token`, bytesToHex(new Uint8Array(32).fill(FILL[label] as number))),
];
const VOTERS = ['v1', 'v2', 'v3', 'v4', 'v5', 'v6', 'v7'];

/** Calls a step until it answers: one that waits on records still on their way. */
async function retried<T>(step: () => Promise<T>, ms = 20_000): Promise<T> {
  const end = realNow() + ms;
  for (;;)
    try {
      return await step();
    } catch (e) {
      if (realNow() > end) throw e;
      await new Promise((r) => setTimeout(r, 100));
    }
}

/** An election with one ballot and its key made; the clock is not moved yet. */
async function election(): Promise<string> {
  const t = token('officer');
  const e = String(
    (
      await cli(
        'officer',
        'officer',
        'create-election',
        ...net,
        ...t,
        '--lead-ms',
        String(LEAD_MS),
        '--window-ms',
        '600000',
      )
    ).electionId,
  );
  const el = ['--election', e];
  const ballot = String(
    (await cli('officer', 'officer', 'ballot-submit', ...net, ...el, ...t)).ballotId,
  );
  await cli('officer', 'officer', 'task-sign', ...net, ...el, '--ballot', ballot, ...t);
  const kht = token('kh');
  for (const kh of ['kh-a', 'kh-b']) {
    const { shareFile } = await cli(
      'officer',
      'officer',
      'invite-keyholder',
      ...net,
      ...el,
      ...t,
      '--name',
      kh,
    );
    await retried(() =>
      cli('keyholder', kh, 'accept', ...net, '--share-file', String(shareFile), ...kht),
    );
  }
  for (let turn = 0; ; turn++) {
    await Promise.all(
      ['kh-a', 'kh-b'].map((kh) =>
        cli('keyholder', kh, 'dkg', ...net, ...el, ...kht, '--bound-ms', '1000').catch(
          (x: unknown) => {
            if (!String(x).includes('dkg-timeout')) throw x;
          },
        ),
      ),
    );
    if ((await cli('keyholder', 'kh-a', 'dkg-status', ...net, ...el)).phase === 'complete')
      return e;
    if (turn > 20)
      throw new Error(
        `the key ceremony did not complete: ${JSON.stringify(await cli('keyholder', 'kh-a', 'dkg-status', ...net, ...el))}`,
      );
  }
}

beforeAll(async () => {
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + ahead);
  mkdirSync(join(root, 'secrets'), { mode: 0o700 });
  const t = token('officer');
  await boot('officer', 'officer');
  const hash = String(
    (await cli('officer', 'officer', 'found', '--name', 'River Town', ...t)).networkHash,
  );
  const id = String(
    (await cli('officer', 'officer', 'authority-id', '--network-hash', hash)).authorityId8,
  );
  net = ['--network', hash];
  at = [...net, '--authority', id];
  const code = join(root, 'secrets', 'code');
  const fp = join(root, 'secrets', 'fp');
  const mint = ['--network-hash', hash, '--code-file', code, '--fingerprint-file', fp];
  await cli('officer', 'officer', 'mint', ...mint);
  for (const kh of ['kh-a', 'kh-b']) {
    await boot('keyholder', kh);
    await cli(
      'keyholder',
      kh,
      'join',
      '--code-file',
      code,
      '--expect-fingerprint-file',
      fp,
      '--network-hash',
      hash,
      '--expect-name',
      'River Town',
      ...token('kh'),
    );
  }
  electionId = await election();
  await cli('officer', 'officer', 'enable-intake', ...at, ...t);
  const e = ['--election', electionId];
  for (const v of VOTERS) {
    await boot('voter', v);
    await cli('voter', v, 'join', '--code-file', code, ...token(v));
    const registrant = file(
      `${v}.json`,
      JSON.stringify({
        firstName: v,
        lastName: 'Rai',
        dob: '1990-01-01',
        email: `${v}@example.org`,
        phone: '9800000000',
        addressLine1: 'Ward 4',
        addressLine2: '',
        addressLine3: '',
        party: '',
      }),
    );
    await cli('voter', v, 'register', ...net, '--registrant-file', registrant, ...e, ...token(v));
    await cli('voter', v, 'stage-association', ...net, ...token(v));
    await cli('officer', 'officer', 'peer-sync', ...at, ...t);
    const rows = (await cli('officer', 'officer', 'registrations', ...at)).rows as Answer[];
    const open = rows.filter((r) => r.status === undefined || r.status === 'pending');
    const request = String((open.at(-1) ?? rows.at(-1))?.requestId);
    await cli(
      'officer',
      'officer',
      'approve',
      ...at,
      '--request',
      request,
      '--checklist',
      'id',
      ...t,
    );
    await cli('officer', 'officer', 'peer-sync', ...at, ...t);
    await cli('voter', v, 'answer-challenge', ...net, ...token(v), '--wait-ms', '5000');
    await cli('officer', 'officer', 'peer-sync', ...at, ...t);
  }
  ahead = LEAD_MS + 1000;
}, 120_000);

afterEach(() => {
  loses.clear();
  swallows.clear();
});

afterAll(async () => {
  for (const d of daemons.values()) await d.stop('test');
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

const isVote = (r: Rec): boolean =>
  r.concept === key(VOTE_BLOCK) || r.concept === key(VOTE_BLOCK_VOTER);
/** The voters of the first test's block. */
let countedVoters: readonly string[] = [];
const e = (): string[] => ['--election', electionId];
const officerLog = async (): Promise<readonly Rec[]> =>
  (await daemons.get(dirOf('officer'))?.peer.storage.log()) ?? [];
const statusOf = (a: Answer): Answer => (a.ballots as Answer[])[0] as Answer;
const send = async (v: string): Promise<Answer> =>
  statusOf(await cli('voter', v, 'send', ...net, ...e(), ...token(v), '--pool-quiet-ms', '1000'));

keeps(
  'C6',
  'a vote is sent only when an officer holds it, any member delivers the block, and counted means its block counts',
  async () => {
    for (const v of VOTERS) await cli('voter', v, 'cast', ...net, ...e(), ...token(v));

    // Every block v1 sends is lost though its courier says otherwise: the others carry it.
    swallows.set('v1', (r) => r.concept === key(VOTE_BLOCK));
    const first = await Promise.all(VOTERS.slice(0, 3).map(send));
    expect(first).toEqual(first.map((s) => ({ ...s, phase: 'sent', counted: true })));
    const log = await officerLog();
    const blocks = log.filter((r) => r.concept === key(VOTE_BLOCK)) as Rec<BlockBody>[];
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.body.voters).toHaveLength(3);
    countedVoters = blocks[0]?.body.voters ?? [];
    expect(log.filter((r) => r.concept === key(VOTE_BLOCK_VOTER))).toHaveLength(3);
    expect(
      log.some(
        (r) =>
          r.concept === key(WITNESS_STAMP) &&
          (r.body as { block?: string }).block === blocks[0]?.id,
      ),
    ).toBe(true);
    // Each vote was filled before it was sealed, so its length says nothing of its answer (law F2).
    for (const v of (blocks[0]?.body as { votes: readonly string[] }).votes)
      expect(((v.split('.')[2] as string).length / 2 - 16) % 64).toBe(0);
    // Asked again, each answers the same and signs nothing more.
    expect(await send('v1')).toMatchObject({ phase: 'sent', counted: true });
    expect((await officerLog()).filter(isVote)).toHaveLength(4);
  },
  60_000,
);

keeps(
  'E3',
  'a member that never delivers its consent is told so, and the others pool again and count once',
  async () => {
    // Nothing v7 sends of its vote arrives, so the block it is in stays incomplete.
    loses.set('v7', isVote);
    const [seven, ...rest] = await Promise.all(['v7', 'v4', 'v5', 'v6'].map(send));
    expect(seven).toMatchObject({ phase: 'not-sent', reason: 'undelivered' });
    for (const s of rest) expect(s).toMatchObject({ phase: 'sent', counted: true });

    const blocks = (
      (await officerLog()).filter((r) => r.concept === key(VOTE_BLOCK)) as Rec<BlockBody>[]
    )
      .filter((b) => !b.body.voters.some((v) => countedVoters.includes(v)))
      .sort((x, y) => y.body.voters.length - x.body.voters.length);
    const [first, again] = blocks as [Rec<BlockBody>, Rec<BlockBody>];
    expect(blocks.map((b) => b.body.voters.length)).toEqual([4, 3]);
    expect(first.body.voters).toEqual(expect.arrayContaining([...again.body.voters]));
    // Every vote was sealed afresh: nothing in the second block shows which vote was in the first.
    expect(again.body.votes.filter((v) => first.body.votes.includes(v))).toEqual([]);

    // The missing consent arrives at last. The first block is whole now, and counts nobody twice:
    // its three other voters counted in the second, which was witnessed before it was whole.
    loses.clear();
    // Asked again, v7 offers the officer at once what it lacks, whatever wait its lost sends left.
    // Its vote is in no block that counts, so it would pool again: its block is void, not in doubt.
    void send('v7').catch(() => undefined);
    await retried(async () => {
      const log = PenLog.of(await officerLog());
      const el = electionIn(log, electionId);
      if (!el) throw new Error('no election');
      const states = new Map(
        judgeBlocks(log, el, electionId, el.castingCloses).map((x) => [x.block.id, x.state]),
      );
      expect([states.get(first.id), states.get(again.id)]).toEqual(['void', 'counts']);
    });
  },
  90_000,
);
