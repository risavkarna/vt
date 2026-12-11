/**
 * Every record is validated before it enters a store, at every door and from any source (plan 1.3,
 * ADR-0002, laws C5 and H4): the writer runs the same checks as every replica. In order:
 *
 * 1. its concept and roles are declared (the registry, law H3);
 * 2. its author is in the network's directory, its id is the hash of its content, its signature
 *    verifies, and no agent key signed a reserved concept (`src/signing.ts`, plan 1.5);
 * 3. some engine validates its concept;
 * 4. that validator accepts it: exactly the body fields the concept names, an author the election
 *    gives that part, the entity and the relations the engine writes.
 *
 * A record fails one of these and is refused, or waits: one that names an election the store does
 * not hold yet is pending until it does. A concept no engine validates yet is refused, so nothing
 * enters a view unchecked. A peer on no network (a daemon before plan 2.1) has no directory, and
 * refuses every record that gets past the registry.
 *
 * @module
 */

import { targets, type PenLog, type Rec, type Registry } from '@cosys/meta';

import {
  ANCHOR,
  DKG_COMMITMENT,
  DKG_SHARE,
  ELECTION,
  ELECTION_KEY,
  KEY_RELEASE,
  REGISTRATION_DECISION,
  REGISTRATION_REQUEST,
  RESULT_SEAL,
  ROLL_FINAL,
  VOTE_BLOCK,
  WITNESS_STAMP,
  key,
} from './concepts';
import type { AnchorBody, BlockBody, ResultBody } from './election/count';
import { electionIn, electionRefusal, type ElectionBody } from './election/election';
import type { CommitmentBody, ReleaseBody, ShareBody } from './election/keys';
import type { DecisionBody, RequestBody, RollBody } from './election/registration';
import type { StampBody } from './election/witness';
import { signatureRefusal, type Directory } from './signing';

/** Why a peer on no network refuses every declared record. */
export const NO_NETWORK = 'this peer is on no network yet';

export type Verdict = 'valid' | { readonly pending: string } | { readonly refused: string };

export interface Doorway {
  /** The concepts this holder admits. */
  readonly concepts: Registry;
  /** Who holds which key on this holder's network; `null` for a peer on no network yet. */
  readonly directory: Directory | null;
}

type Validator = (r: Rec, held: PenLog) => Verdict;

const refused = (why: string): Verdict => ({ refused: why });
const ok = (cond: boolean, why: string): Verdict => (cond ? 'valid' : refused(why));
const all = (...checks: (() => Verdict)[]): Verdict => {
  for (const c of checks) {
    const v = c();
    if (v !== 'valid') return v;
  }
  return 'valid';
};
const obj = (x: unknown): x is Readonly<Record<string, unknown>> =>
  typeof x === 'object' && x !== null && !Array.isArray(x);
const strings = (x: unknown): x is readonly string[] =>
  Array.isArray(x) && x.every((s) => typeof s === 'string');
const text = (x: unknown): x is string => typeof x === 'string' && x !== '';
/** Whether a body has exactly these fields, so a record carries nothing its concept does not name. */
const fields = (b: unknown, names: readonly string[]): boolean =>
  obj(b) && JSON.stringify(Object.keys(b).sort()) === JSON.stringify([...names].sort());
const sorted = (xs: readonly string[]): boolean => xs.every((x, i) => i === 0 || xs[i - 1]! <= x);
const HASH = /^[0-9a-f]{64}$/;
const json = (x: unknown): string => JSON.stringify(x);
const only = (r: Rec, role: string, target: string): boolean =>
  json(r.refs) === json([{ role, target }]);

/** The election a record names, if the store holds it. */
function election(
  held: PenLog,
  id: unknown,
  then: (e: ElectionBody, id: string) => Verdict,
): Verdict {
  if (typeof id !== 'string') return refused('it names no election');
  const e = electionIn(held, id);
  return e ? then(e, id) : { pending: `election ${id} is not held yet` };
}

/** The one record a role names, if the store holds it. */
function named(r: Rec, role: string, held: PenLog, then: (t: Rec) => Verdict): Verdict {
  const ts = targets(r, role);
  if (ts.length !== 1) return refused(`it names one record by ${role}`);
  const t = held.get(ts[0]!);
  return t ? then(t) : { pending: `${ts[0]} is not held yet` };
}

const officer = (e: ElectionBody, r: Rec): Verdict =>
  ok(e.officers.includes(r.author), `${r.author} is not an officer of this election`);
const keyholder = (e: ElectionBody, r: Rec): Verdict =>
  ok(e.keyholders.includes(r.author), `${r.author} is not a keyholder of this election`);

/** A body with exactly these fields, checked before anything reads it. */
const shaped = (r: Rec, names: readonly string[], then: () => Verdict): Verdict =>
  fields(r.body, names) ? then() : refused(`its body has exactly: ${names.join(', ')}`);

const ELECTION_FIELDS = [
  'title',
  'officers',
  'officerNeed',
  'tsas',
  'tsaNeed',
  'keyholders',
  'keyholderNeed',
  'ballots',
  'registrationEnds',
  'draftsClose',
  'castingOpens',
  'castingCloses',
];

/** A record of the key ceremony: by a keyholder of its election, with this entity and no relation. */
const ceremony = (
  r: Rec,
  held: PenLog,
  names: readonly string[],
  entity: (id: string) => string,
  more: (e: ElectionBody) => Verdict = () => 'valid',
): Verdict =>
  shaped(r, names, () =>
    election(held, (r.body as { election?: unknown }).election, (e, id) =>
      all(
        () => keyholder(e, r),
        () => ok(r.entity === entity(id), `its entity is ${entity('<election>')}`),
        () => more(e),
      ),
    ),
  );

const VALIDATORS: Readonly<Record<string, Validator>> = {
  [key(ELECTION)]: (r) =>
    shaped(r, ELECTION_FIELDS, () => {
      const b = r.body as ElectionBody;
      let bad: string | null;
      try {
        bad = electionRefusal(b);
      } catch {
        bad = 'its body is not an election';
      }
      return all(
        () => ok(bad === null, bad ?? ''),
        () => ok(strings(b.officers) && b.officers.includes(r.author), 'its author is an officer'),
        () => ok(strings(b.keyholders), 'its keyholders are named'),
        () => ok(r.entity === `election/${b.title}`, "an election's entity is election/<title>"),
        () => ok(r.refs.length === 0, 'an election names no record'),
      );
    }),

  [key(REGISTRATION_REQUEST)]: (r, held) =>
    shaped(r, ['election'], () =>
      election(held, (r.body as RequestBody).election, (_e, id) =>
        all(
          () =>
            ok(
              r.entity === `${id}/voter/${r.author}`,
              "a request's entity is <election>/voter/<author>",
            ),
          () => ok(r.refs.length === 0, 'a request names no record'),
        ),
      ),
    ),

  [key(REGISTRATION_DECISION)]: (r, held) =>
    shaped(r, ['outcome'], () =>
      named(r, 'decides', held, (req) => {
        if (req.concept !== key(REGISTRATION_REQUEST))
          return refused('only a registration request can be decided');
        const b = r.body as DecisionBody;
        return election(held, (req.body as RequestBody).election, (e) =>
          all(
            () => officer(e, r),
            () => ok(r.entity === req.entity, 'a decision has the entity of its request'),
            () => ok(b.outcome === 'a' || b.outcome === 'r', 'its outcome is a or r'),
            () => ok(r.refs.length === 1, 'a decision names only its request'),
          ),
        );
      }),
    ),

  [key(ROLL_FINAL)]: (r, held) =>
    shaped(r, ['election', 'voters'], () => {
      const b = r.body as RollBody;
      return election(held, b.election, (e, id) =>
        all(
          () => officer(e, r),
          () => ok(r.entity === `${id}/roll`, "a roll's entity is <election>/roll"),
          () => ok(only(r, 'seals', id), 'it seals its election'),
          () => ok(strings(b.voters), 'its voters are named'),
        ),
      );
    }),

  [key(WITNESS_STAMP)]: (r, held) =>
    shaped(r, ['event', 'at'], () => {
      const b = r.body as StampBody;
      const [id] = targets(r, 'seals');
      return election(held, id, (e, eid) =>
        all(
          () => ok(only(r, 'seals', eid), 'a stamp names only its election'),
          () => ok(e.tsas.includes(r.author), `${r.author} is not a TSA of this election`),
          () =>
            ok(
              b.event === 'drafts_close' || b.event === 'polls_closed',
              'it stamps drafts_close or polls_closed',
            ),
          () => ok(r.entity === `${eid}/${b.event}`, "a stamp's entity is <election>/<event>"),
          () => ok(b.at === r.stamp, 'a stamp is stamped at the time it witnesses'),
        ),
      );
    }),

  [key(DKG_COMMITMENT)]: (r, held) =>
    ceremony(
      r,
      held,
      ['election', 'commitment', 'transportKey'],
      (id) => `${id}/dkg/${r.author}`,
      () => {
        const b = r.body as CommitmentBody;
        return all(
          () => ok(r.refs.length === 0, 'a commitment names no record'),
          () => ok(text(b.transportKey), 'it names a transport key'),
          () =>
            ok(
              fields(b.commitment, ['identifier', 'commitment', 'proofOfKnowledge']) &&
                text(b.commitment.identifier) &&
                strings(b.commitment.commitment) &&
                text(b.commitment.proofOfKnowledge),
              'its commitment has an identifier, coefficients and a proof of knowledge',
            ),
        );
      },
    ),

  [key(DKG_SHARE)]: (r, held) => {
    const to = (r.body as Partial<ShareBody> | null)?.to;
    return ceremony(
      r,
      held,
      ['election', 'to', 'box'],
      (id) => `${id}/dkg/${r.author}/${String(to)}`,
      (e) => {
        const b = r.body as ShareBody;
        return all(
          () => ok(r.refs.length === 0, 'a share names no record'),
          () =>
            ok(
              typeof to === 'string' && to !== r.author && e.keyholders.includes(to),
              'it is sealed to another keyholder of its election',
            ),
          () =>
            ok(
              fields(b.box, ['epk', 'nonce', 'ct']) &&
                text(b.box.epk) &&
                text(b.box.nonce) &&
                text(b.box.ct),
              'it is a sealed box',
            ),
        );
      },
    );
  },

  [key(ELECTION_KEY)]: (r, held) =>
    ceremony(
      r,
      held,
      ['election', 'groupKey', 'verifyingShares'],
      (id) => `${id}/key/${r.author}`,
      () => {
        const b = r.body as { election: string; groupKey: unknown; verifyingShares: unknown };
        return all(
          () => ok(only(r, 'cosigns', b.election), 'it co-signs its election'),
          () => ok(text(b.groupKey), 'it names the group key'),
          () =>
            ok(
              obj(b.verifyingShares) && Object.values(b.verifyingShares).every(text),
              'it names each verifying share',
            ),
        );
      },
    ),

  [key(KEY_RELEASE)]: (r, held) =>
    ceremony(
      r,
      held,
      ['election', 'share'],
      (id) => `${id}/release/${r.author}`,
      () => {
        const b = r.body as ReleaseBody;
        return all(
          () => ok(r.refs.length === 0, 'a release names no record'),
          () =>
            ok(
              fields(b.share, ['identifier', 'signingShare']) &&
                text(b.share.identifier) &&
                text(b.share.signingShare),
              'it releases one key share',
            ),
        );
      },
    ),

  [key(VOTE_BLOCK)]: (r, held) =>
    shaped(r, ['election', 'ballot', 'votes', 'voters'], () => {
      const b = r.body as BlockBody;
      return election(held, b.election, (e, id) => {
        const ballot = e.ballots.find((x) => x.id === b.ballot);
        if (!ballot) return refused('it names no ballot of its election');
        const { votes, voters } = b;
        return all(
          () => ok(strings(votes) && strings(voters), 'its votes and voters are named'),
          () =>
            ok(
              votes.length === voters.length && voters.length > 0,
              'it holds as many votes as voters',
            ),
          () => ok(sorted(votes) && sorted(voters), 'votes and voters are each sorted'),
          () => ok(new Set(voters).size === voters.length, 'no voter twice'),
          // The pool writes a block once, as its first voter: another voter of it cannot write it again.
          () => ok(voters[0] === r.author, 'its author is its first voter'),
          () =>
            ok(
              r.entity === `${id}/${ballot.id}/block`,
              "a block's entity is <election>/<ballot>/block",
            ),
          () => ok(r.refs.length === 0, 'a block names no record'),
        );
      });
    }),

  [key(RESULT_SEAL)]: (r, held) =>
    shaped(r, ['election', 'root'], () => {
      const b = r.body as ResultBody;
      return election(held, b.election, (e, id) =>
        all(
          () => officer(e, r),
          () => ok(typeof b.root === 'string' && HASH.test(b.root), 'it seals a tally root'),
          () => ok(r.entity === `${id}/result`, "a result's entity is <election>/result"),
          () => ok(only(r, 'seals', id), 'it seals its election'),
        ),
      );
    }),

  [key(ANCHOR)]: (r, held) =>
    shaped(r, ['election', 'setHash', 'store'], () => {
      const b = r.body as AnchorBody;
      return election(held, b.election, (e, id) =>
        all(
          () => officer(e, r),
          () => ok(typeof b.setHash === 'string' && HASH.test(b.setHash), 'it anchors a hash'),
          () => ok(text(b.store), 'it names the store'),
          () => ok(r.entity === `${id}/anchor`, "an anchor's entity is <election>/anchor"),
          () => ok(only(r, 'subject', id), 'it names its election'),
        ),
      );
    }),
};

/** The concepts some engine validates today. Every other concept is refused. */
export const VALIDATED: readonly string[] = Object.keys(VALIDATORS);

/** Checks a record against what a holder holds. */
export function validate(r: Rec, held: PenLog, at: Doorway): Verdict {
  const undeclared = at.concepts.refusal(r);
  if (undeclared !== null) return refused(undeclared);
  if (at.directory === null) return refused(NO_NETWORK);
  const unsigned = signatureRefusal(at.directory, r);
  if (unsigned !== null) return refused(unsigned);
  const v = VALIDATORS[r.concept];
  if (!v) return refused(`no engine validates ${r.concept} yet`);
  return v(r, held);
}
