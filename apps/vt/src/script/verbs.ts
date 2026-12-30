/**
 * vt's verbs, by role. A verb's name and meaning follow upstream `vt` where upstream has one
 * (spec/verbs.md); a verb upstream lacks belongs to a deviation (spec/deviations.md):
 * `officer roll-final`, `officer anchor` and `tsa stamp` (X3, X4, X5), `voter drafts` (X5).
 *
 * Every verb takes the world, the acting party and its arguments, and returns a JSON answer. The
 * answer is what the differential runner compares (ADR-0009). Errors are refusals with a reason.
 *
 * @module
 */

import type { Rec } from '@cosys/meta';

import {
  CERTIFICATION_PROPOSAL,
  ELECTION,
  REGISTRATION_REQUEST,
  VOTE_BLOCK,
  key,
} from '../concepts';
import {
  anchor,
  finalSetHash,
  formBlocks,
  result,
  signResult,
  type BlockBody,
} from '../election/count';
import { createElection, electionIn, type ElectionBody } from '../election/election';
import {
  approved,
  decide,
  finalRoll,
  requestRegistration,
  signRoll,
  status,
  type RequestBody,
} from '../election/registration';
import {
  certification,
  cosignCertification,
  proposeCertification,
  type Certification,
  type Outcome,
  type ProposalBody,
} from '../election/certify';
import { electionKey, keyPhase, releaseCount } from '../election/keys';
import type { FinalBody } from '../election/vote';
import { stamp, stampBlock, type WitnessedEvent } from '../election/witness';
import type { Role, World } from '../world';

export type Args = Readonly<Record<string, string | number | boolean | undefined>>;
export type Answer = Readonly<Record<string, unknown>>;
export type Verb = (w: World, actor: string, args: Args) => Promise<Answer>;

const str = (a: Args, k: string): string => {
  const v = a[k];
  if (typeof v !== 'string' || v === '') throw new Error(`--${k} is required`);
  return v;
};
const at = (w: World, a: Args): number =>
  typeof a['at'] === 'number' ? (a['at'] as number) : w.now;

async function electionOf(
  w: World,
  actor: string,
  a: Args,
): Promise<{ id: string; e: ElectionBody }> {
  const id = str(a, 'election');
  const e = electionIn(await w.log(actor), id);
  if (!e) throw new Error(`no election ${id} on this peer`);
  return { id, e };
}

async function requestOf(w: World, actor: string, electionId: string, voter: string): Promise<Rec> {
  const req = (await w.log(actor))
    .ofConcept(key(REGISTRATION_REQUEST))
    .find((r) => r.author === voter && (r.body as RequestBody).election === electionId);
  if (!req) throw new Error(`no registration request from ${voter}`);
  return req;
}

async function rollOf(
  w: World,
  actor: string,
  id: string,
  e: ElectionBody,
): Promise<readonly string[]> {
  return finalRoll(await w.log(actor), e, id) ?? [];
}

const officer: Readonly<Record<string, Verb>> = {
  async 'create-election'(w, actor, a) {
    const body = JSON.parse(str(a, 'json')) as ElectionBody;
    const r = createElection(actor, at(w, a), body);
    await w.publish(actor, r);
    return { election: r.id, title: body.title };
  },
  async elections(w, actor) {
    const log = await w.log(actor);
    return {
      elections: log
        .ofConcept(key(ELECTION))
        .map((r) => ({ election: r.id, title: (r.body as ElectionBody).title })),
    };
  },
  async tasks(w, actor, a) {
    const { id, e } = await electionOf(w, actor, a);
    const log = await w.log(actor);
    const pending = log
      .ofConcept(key(REGISTRATION_REQUEST))
      .filter((r) => (r.body as RequestBody).election === id)
      .map((r) => r.author)
      .filter((v) => status(log, e, id, v) === 'p')
      .sort();
    return { pending };
  },
  async approve(w, actor, a) {
    const { id, e } = await electionOf(w, actor, a);
    const voter = str(a, 'voter');
    await w.publish(actor, decide(actor, e, await requestOf(w, actor, id, voter), 'a', at(w, a)));
    return { voter, status: status(await w.log(actor), e, id, voter) };
  },
  async refuse(w, actor, a) {
    const { id, e } = await electionOf(w, actor, a);
    const voter = str(a, 'voter');
    await w.publish(actor, decide(actor, e, await requestOf(w, actor, id, voter), 'r', at(w, a)));
    return { voter, status: status(await w.log(actor), e, id, voter) };
  },
  async registrants(w, actor, a) {
    const { id, e } = await electionOf(w, actor, a);
    const log = await w.log(actor);
    return { approved: approved(log, e, id), roll: finalRoll(log, e, id) };
  },
  async 'roll-final'(w, actor, a) {
    const { id, e } = await electionOf(w, actor, a);
    await w.publish(actor, signRoll(actor, e, id, await w.log(actor), at(w, a)));
    return { roll: finalRoll(await w.log(actor), e, id) };
  },
  async tally(w, actor, a) {
    const { id, e } = await electionOf(w, actor, a);
    const r = result(await w.log(actor), e, id, await rollOf(w, actor, id, e));
    return r.status === 'open'
      ? { status: 'open' }
      : { status: r.status, counts: r.tally.counts, disputed: r.tally.disputed };
  },
  async publish(w, actor, a) {
    const { id, e } = await electionOf(w, actor, a);
    const r = result(await w.log(actor), e, id, await rollOf(w, actor, id, e));
    if (r.status === 'open')
      throw new Error(
        'no tally to sign: polls closed are not witnessed, or too few keys are released',
      );
    await w.publish(actor, signResult(actor, e, id, r.tally, at(w, a)));
    return { status: result(await w.log(actor), e, id, await rollOf(w, actor, id, e)).status };
  },
  async results(w, actor, a) {
    const { id, e } = await electionOf(w, actor, a);
    const r = result(await w.log(actor), e, id, await rollOf(w, actor, id, e));
    return r.status === 'sealed'
      ? { status: 'sealed', counts: r.tally.counts, root: r.root }
      : { status: r.status };
  },
  /**
   * Certifies the sealed tally: co-signs a waiting proposal with the same outcome and statement, or
   * proposes one. `--outcome positive|negative`, optional `--statement`.
   */
  async 'certify-election'(w, actor, a) {
    const { id, e } = await electionOf(w, actor, a);
    const log = await w.log(actor);
    const r = result(log, e, id, await rollOf(w, actor, id, e));
    if (r.status !== 'sealed') throw new Error('no sealed result to certify yet');
    const outcome = str(a, 'outcome') as Outcome;
    const statement = typeof a['statement'] === 'string' ? a['statement'] : '';
    const waiting = log
      .ofConcept(key(CERTIFICATION_PROPOSAL))
      .find(
        (x): x is Rec<ProposalBody> =>
          (x.body as ProposalBody).election === id &&
          (x.body as ProposalBody).root === r.root &&
          (x.body as ProposalBody).outcome === outcome &&
          (x.body as ProposalBody).statement === statement,
      );
    await w.publish(
      actor,
      waiting && waiting.author !== actor
        ? cosignCertification(actor, e, waiting, at(w, a))
        : proposeCertification(actor, e, id, r.root, outcome, statement, at(w, a)),
    );
    return certificationAnswer(certification(await w.log(actor), e, id, r.root));
  },
  /** The election's certification: certified, or the proposals waiting for co-signers. */
  async certifications(w, actor, a) {
    const { id, e } = await electionOf(w, actor, a);
    const log = await w.log(actor);
    const r = result(log, e, id, await rollOf(w, actor, id, e));
    return certificationAnswer(certification(log, e, id, r.status === 'sealed' ? r.root : null));
  },
  async anchor(w, actor, a) {
    const { id } = await electionOf(w, actor, a);
    const rec = anchor(actor, id, await w.log(actor), str(a, 'store'), at(w, a));
    await w.publish(actor, rec);
    return { setHash: finalSetHash(await w.log(actor), id) };
  },
};

const voter: Readonly<Record<string, Verb>> = {
  async register(w, actor, a) {
    const { id } = await electionOf(w, actor, a);
    await w.publish(actor, requestRegistration(actor, id, at(w, a)));
    return { status: 'p' };
  },
  async 'read-decision'(w, actor, a) {
    const { id, e } = await electionOf(w, actor, a);
    return { status: status(await w.log(actor), e, id, actor) };
  },
  async cast(w, actor, a) {
    const { id, e } = await electionOf(w, actor, a);
    const d = w.device(actor, e, id);
    d.observe(await w.log(actor));
    const r = d.draft(str(a, 'ballot'), str(a, 'choice'), at(w, a));
    return {
      ballot: str(a, 'ballot'),
      drafts: d.drafts().filter((x) => x.entity === r.entity).length,
    };
  },
  async drafts(w, actor, a) {
    const { id, e } = await electionOf(w, actor, a);
    const d = w.device(actor, e, id);
    d.observe(await w.log(actor));
    const ballot = str(a, 'ballot');
    return {
      live: d.liveDraft(ballot)?.body.choice ?? null,
      versions: d.drafts().filter((x) => x.entity === `${id}/${ballot}`).length,
      closed: d.closed(),
    };
  },
  async send(w, actor, a) {
    const { id, e } = await electionOf(w, actor, a);
    const t = at(w, a);
    if (t < e.castingOpens || t >= e.castingCloses) throw new Error('outside the casting period');
    const d = w.device(actor, e, id);
    if (!d.observe(await w.log(actor)))
      throw new Error('drafts are not closed yet: waiting for the TSAs');
    const k = electionKey(await w.log(actor), e, id);
    if (!k) throw new Error('the election key is not ready: the keyholders have not finished');
    const f = d.finalVote(str(a, 'ballot'), k.groupKey);
    if (!f) throw new Error('no draft to cast on this ballot');
    const q = w.pool.get(id) ?? [];
    if (q.some((x) => x.author === actor && x.body.ballot === f.body.ballot)) return { sent: true }; // already handed in: the first sealing stands
    if (!q.some((x) => x.id === f.id)) q.push(w.sign(actor, f as Rec<FinalBody>));
    w.pool.set(id, q);
    return { sent: true };
  },
  async receipt(w, actor, a) {
    const { id } = await electionOf(w, actor, a);
    const ballot = str(a, 'ballot');
    const block = (await w.log(actor))
      .ofConcept(key(VOTE_BLOCK))
      .find(
        (r) =>
          (r.body as BlockBody).election === id &&
          (r.body as BlockBody).ballot === ballot &&
          (r.body as BlockBody).voters.includes(actor),
      );
    return { found: block !== undefined };
  },
  /** The voter's recount: the counted records it does not hold come from an officer first. */
  async results(w, actor, a) {
    const { id } = await electionOf(w, actor, a);
    await w.fetchCount(actor, id);
    return officer['results'] ? officer['results'](w, actor, a) : {};
  },
  /** The election's keyholders and how many have released their shares. */
  async keyholders(w, actor, a) {
    const { id, e } = await electionOf(w, actor, a);
    return { keyholders: e.keyholders, ...releaseCount(await w.log(actor), e, id) };
  },
};

const keyholder: Readonly<Record<string, Verb>> = {
  /** Takes this keyholder's next DKG step: commit, seal its shares, or state the key it derived. */
  async dkg(w, actor, a) {
    const { id, e } = await electionOf(w, actor, a);
    const h = w.keyholder(actor, e, id);
    const due = h.step(await w.log(actor), at(w, a));
    for (const r of due) await w.publish(actor, r);
    return {
      published: due.length,
      ...phaseAnswer(keyPhase(await w.log(actor), e, id, at(w, a))),
    };
  },
  async 'dkg-status'(w, actor, a) {
    const { id, e } = await electionOf(w, actor, a);
    return phaseAnswer(keyPhase(await w.log(actor), e, id, at(w, a)));
  },
  /** Releases this keyholder's share; refused until polls closed are witnessed (F6). */
  async release(w, actor, a) {
    const { id, e } = await electionOf(w, actor, a);
    const h = w.keyholder(actor, e, id);
    await w.publish(actor, h.release(await w.log(actor), at(w, a)));
    return releaseCount(await w.log(actor), e, id);
  },
};

function certificationAnswer(c: Certification): Answer {
  if (c.status === 'certified')
    return {
      certifications: [
        {
          status: 'certified',
          outcome: c.outcome,
          statement: c.statement,
          tallyRoot: c.root,
          signed: c.signed,
        },
      ],
    };
  if (c.status === 'waiting')
    return {
      certifications: c.proposals.map((p) => ({
        status: 'waiting',
        outcome: p.outcome,
        signed: p.signed,
      })),
    };
  return { certifications: [] };
}

function phaseAnswer(p: ReturnType<typeof keyPhase>): Answer {
  if (p.phase === 'ready') return { phase: 'ready', attempt: p.attempt, groupKey: p.key.groupKey };
  if (p.phase === 'failed') return { phase: 'failed', reason: p.reason };
  // `overdue` is upstream's name for keyholders silent past the round deadline: a flag, not an action.
  return { phase: p.phase, attempt: p.attempt, waiting: p.waiting, overdue: p.late };
}

const tsa: Readonly<Record<string, Verb>> = {
  async stamp(w, actor, a) {
    const { id } = await electionOf(w, actor, a);
    const event = str(a, 'event') as WitnessedEvent;
    if (event !== 'drafts_close' && event !== 'polls_closed') throw new Error(`no event ${event}`);
    await w.publish(actor, stamp(actor, id, event, at(w, a)));
    return { event };
  },
};

/** Forms the pools of an election from every final vote handed in, and publishes the blocks. */
export async function formPools(w: World, electionId: string, reader: string): Promise<Answer> {
  const log = await w.log(reader);
  const e = electionIn(log, electionId);
  if (!e) throw new Error(`no election ${electionId}`);
  // A final vote whose signature does not hold never reaches a block (laws C5, A3). Final votes
  // are not shared records, so only the signature is checked here, not the shared registry (T9).
  const handed = w.pool.get(electionId) ?? [];
  const unsigned = handed.flatMap((f) => {
    const reason = w.signatureRefusal(f);
    return reason === null ? [] : [{ voter: f.author, ballot: f.body.ballot, reason }];
  });
  const finals = handed.filter((f) => w.signatureRefusal(f) === null);
  const formed = formBlocks(finals, e, electionId, finalRoll(log, e, electionId) ?? [], w.now);
  const blocks = formed.blocks;
  const refused = [...unsigned, ...formed.refused];
  for (const b of blocks) await w.publish(b.author, b);
  // The election's TSAs stamp each block as it arrives, as an officer's daemon does (law E4).
  await w.settle();
  for (const b of blocks) for (const t of e.tsas) await w.publish(t, stampBlock(t, b.id, w.now));
  w.pool.delete(electionId);
  return { blocks: blocks.length, refused };
}

export const VERBS: Readonly<Record<Role, Readonly<Record<string, Verb>>>> = {
  officer,
  keyholder,
  voter,
  tsa,
};

/** Every verb this vt serves, by role: the answer to `vt <role> verbs`. */
export const verbList = (role: Role): string[] => Object.keys(VERBS[role]).sort();
