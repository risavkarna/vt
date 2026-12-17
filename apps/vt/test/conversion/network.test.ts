/**
 * The conversion on the network family (plan 1.4, first slice): upstream's `Authority`, `Network`, `Admin`,
 * `Officer` and `AdminCancellation` rows to vt's records. Seeded tests of A2 (the back-map gives the
 * row again), G1 (every relation lands on the converted record it named) and G3 (the `network` and
 * `admin` reads commute with the conversion). They are not `keeps` tests: the laws leave the ratchet when it covers
 * every table the read verbs show.
 */

import {
  commutes,
  forAll,
  gen,
  injectiveLaw,
  lensLaws,
  roundTrips,
  translate,
  translateLog,
  type Gen,
  type View,
} from '@cosys/meta';
import { describe, expect, it } from 'vitest';

import { sharedRegistry } from '../../src/concepts';
import { UPSTREAM_TABLES } from '../../src/schema/upstream-tables';
import {
  NETWORK_CONVERSION,
  NETWORK_TABLES,
  canonicalOf,
  h16,
  msOf,
} from '../../src/conversion/network';
import {
  rowConcept,
  upstreamAdmin,
  upstreamLog,
  upstreamNetwork,
  type AdminAnswer,
  type NetworkAnswer,
  type Row,
  type UpstreamState,
} from '../../src/conversion/upstream';
import { adminView, networkView } from '../../src/views/governance';

const RUNS = 200;

/** The answers are compared as they are: the bisimulation's normalisation is the runner's. */
const same = <T>(x: T): T => x;
const upstreamNetworkRead: View<NetworkAnswer | null, Row> = {
  name: 'upstream network',
  of: (rs) => upstreamNetwork(rs),
};

const SCOPES = ['rn', 'rad', 'vrg', 'iad', 'uai', 'ceb', 'mel', 'cap', 'ik'];
const AUTHORITIES = ['a1b2c3d4e5f60718', 'b2c3d4e5f6071829', 'c3d4e5f60718293a'];
const USERS = ['u0aa11bb22cc33dd', 'u1bb22cc33dd44ee', 'u2cc33dd44ee55ff', 'u3dd44ee55ff6600'];
const BASE = msOf('2026-12-01T00:00:00');
/** A few times a day apart, so administrations tie with `now` and with each other. */
const time: Gen<number> = (r) => BASE + gen.int(0, 6)(r) * 86_400_000;

const maybe =
  <T>(g: Gen<T>, p = 0.3): Gen<T | null> =>
  (r) =>
    r() < p ? null : g(r);
const text =
  (prefix: string): Gen<string> =>
  (r) =>
    `${prefix} ${gen.int(1, 9)(r)}`;

const imageRef: Gen<string | null> = (r) =>
  gen.pick<string | null>([
    null,
    JSON.stringify({ url: 'https://example.org/a.png' }),
    JSON.stringify({ cid: 'bafyexample' }),
    JSON.stringify({ url: '  ', cid: 'bafyother' }),
    JSON.stringify('https://example.org/b.png'),
    JSON.stringify({ url: '' }),
  ])(r);

const policies: Gen<string> = (r) =>
  JSON.stringify(
    gen.array((q) => ({ policy: gen.pick(SCOPES)(q), threshold: gen.int(1, 3)(q) }), 4)(r),
  );

const distinctBy = <T>(xs: readonly T[], k: (x: T) => string): T[] => {
  const seen = new Set<string>();
  return xs.filter((x) => !seen.has(k(x)) && (seen.add(k(x)), true));
};

/** An upstream state as its engines write it. */
const states: Gen<UpstreamState> = (r) => {
  const authorities = AUTHORITIES.slice(0, gen.int(1, AUTHORITIES.length)(r)).map((id): Row => ({
    Id: id,
    Name: text('Authority')(r),
    DomainName: maybe(text('domain'))(r),
    ImageRef: imageRef(r),
  }));
  const admins: Row[] = distinctBy(
    authorities.flatMap((a) =>
      gen.array(
        (q): Row => ({
          AuthorityId: a.Id ?? null,
          EffectiveAt: canonicalOf(time(q)),
          ThresholdPolicies: policies(q),
        }),
        4,
      )(r),
    ),
    (a) => `${a.AuthorityId}/${a.EffectiveAt}`,
  );
  const officers: Row[] = admins.flatMap((a) =>
    distinctBy(
      gen.array(
        (q): Row => ({
          AuthorityId: a.AuthorityId ?? null,
          AdminEffectiveAt: a.EffectiveAt ?? null,
          UserId: gen.pick(USERS)(q),
          Title: maybe(text('Officer'))(q),
          Scopes: JSON.stringify(gen.array(gen.pick(SCOPES), 3)(q)),
        }),
        3,
      )(r),
      (o) => String(o.UserId),
    ),
  );
  const cancellations: Row[] = admins
    .filter(() => r() < 0.25)
    .map((a) => ({
      AuthorityId: a.AuthorityId ?? null,
      AdminEffectiveAt: a.EffectiveAt ?? null,
      UserId: gen.pick(USERS)(r),
    }));
  const proposals: Row[] = distinctBy(
    gen.array(
      (q): Row => ({
        Name: `Network ${gen.int(1, 3)(q)}`,
        Revision: gen.int(1, 3)(q),
        ImageRef: imageRef(q),
        Relays: JSON.stringify(gen.array(text('/relay'), 3)(q)),
        TimestampAuthorities: JSON.stringify([]),
        NumberRequiredTSAs: gen.int(0, 3)(q),
        ElectionType: gen.pick(['o', 'a'])(q),
      }),
      4,
    )(r),
    (p) => `${p.Name}/${p.Revision}`,
  );
  const revisionCancellations: Row[] = proposals
    .filter(() => r() < 0.3)
    .map((p) => ({
      Name: p.Name ?? null,
      Revision: p.Revision ?? null,
      CancelledAt: canonicalOf(time(r)),
    }));
  const id = gen.pick(['net0001', 'net0002'])(r);
  const network: Row[] =
    r() < 0.15
      ? []
      : [
          {
            Id: id,
            Hash: h16(id),
            // Sometimes an authority this replica does not hold yet.
            PrimaryAuthorityId: r() < 0.1 ? AUTHORITIES[2]! : (authorities[0]?.Id ?? null),
            Name: `Network ${gen.int(1, 3)(r)}`,
            ImageRef: imageRef(r),
            Relays: JSON.stringify(gen.array(text('/relay'), 3)(r)),
            TimestampAuthorities: JSON.stringify(
              gen.array((q) => ({ url: `https://tsa${gen.int(1, 3)(q)}.example` }), 3)(r),
            ),
            NumberRequiredTSAs: maybe(gen.int(0, 3), 0.1)(r),
            ElectionType: gen.pick(['o', 'a'])(r),
          },
        ];
  return {
    Authority: authorities,
    Admin: admins,
    Network: network,
    Officer: officers,
    AdminCancellation: cancellations,
    ProposedNetwork: proposals,
    RevisionCancellation: revisionCancellations,
  };
};

describe('the conversion on the network family (plan 1.4)', () => {
  it('maps each table to a concept plan 1.1 gives it, and vt admits every converted record', () => {
    for (const [table, m] of Object.entries(NETWORK_TABLES)) {
      const mapped = UPSTREAM_TABLES[table];
      expect(mapped && 'concepts' in mapped ? mapped.concepts : []).toContain(m.concept);
    }
    const shared = sharedRegistry();
    forAll(
      'converted records are admitted',
      states,
      (s) => {
        const log = upstreamLog(s);
        const there = translateLog(NETWORK_CONVERSION, log);
        return (
          there.records().length === log.records().length &&
          there.records().every((rec) => shared.refusal(rec) === null)
        );
      },
      { seed: 9, runs: RUNS },
    );
  });

  it('A2: the back-map gives every row again', () => {
    forAll('A2 network family', states, (s) => roundTrips(NETWORK_CONVERSION, upstreamLog(s)), {
      seed: 10,
      runs: RUNS,
    });
  });

  it('L2: the conversion is a well-behaved lens on whole logs (GetPut and PutGet), and keeps rows apart', () => {
    const logs = (r: () => number) => upstreamLog(states(r));
    lensLaws(NETWORK_CONVERSION, logs, { seed: 11, runs: RUNS });
    injectiveLaw(NETWORK_CONVERSION, logs, { seed: 12, runs: RUNS });
  });

  it('G1: every relation lands on the converted record it named', () => {
    forAll(
      'G1 network family',
      states,
      (s) => {
        const log = upstreamLog(s);
        const there = translateLog(NETWORK_CONVERSION, log);
        let relations = 0;
        for (const r of log.records()) {
          const t = translate(NETWORK_CONVERSION, r);
          if (!t) return false;
          for (const ref of r.refs) {
            relations++;
            const target = log.get(ref.target);
            const landed = there.get(ref.target);
            if (!target || !landed) return false;
            if (landed.concept !== NETWORK_CONVERSION.concepts[target.concept]) return false;
            if (!t.refs.some((x) => x.role === ref.role && x.target === ref.target)) return false;
          }
        }
        return relations > 0 || log.records().length < 3;
      },
      { seed: 11, runs: RUNS },
    );
  });

  it('G3: the network read commutes with the conversion', () => {
    let founded = 0;
    let proposed = 0;
    let orphaned = 0;
    forAll(
      'G3 network',
      states,
      (s) => {
        const log = upstreamLog(s);
        const before = upstreamNetwork(log.records());
        if (before) founded++;
        if (before?.proposed) proposed++;
        if (!before && (s.Network ?? []).length > 0) orphaned++;
        return commutes(NETWORK_CONVERSION, upstreamNetworkRead, networkView, same, log);
      },
      { seed: 12, runs: RUNS },
    );
    expect(founded).toBeGreaterThan(RUNS / 2);
    expect(proposed).toBeGreaterThan(RUNS / 4);
    expect(orphaned).toBeGreaterThan(0);
  });

  it('G3: the admin read commutes with the conversion, at every time and for every authority', () => {
    let current = 0;
    let withOfficers = 0;
    forAll(
      'G3 admin',
      (r) => ({
        s: states(r),
        authority: gen.pick(AUTHORITIES)(r),
        now: time(r) + gen.int(-1, 1)(r) * 1000,
      }),
      ({ s, authority, now }) => {
        const log = upstreamLog(s);
        const before = upstreamAdmin(log.records(), authority, canonicalOf(now));
        if (before) current++;
        if (before && before.officers.length > 0) withOfficers++;
        const upstreamRead: View<AdminAnswer | null, Row> = {
          name: 'upstream admin',
          of: (rs) => upstreamAdmin(rs, authority, canonicalOf(now)),
        };
        return commutes(NETWORK_CONVERSION, upstreamRead, adminView(authority, now), same, log);
      },
      { seed: 13, runs: RUNS },
    );
    expect(current).toBeGreaterThan(RUNS / 4);
    expect(withOfficers).toBeGreaterThan(RUNS / 8);
  });

  it('refuses a table it does not convert yet, and a datetime that is not canonical', () => {
    expect(() => upstreamLog({ Election: [{ Id: 'e1' }] })).toThrow(/no conversion for/);
    expect(() => msOf('2026-12-01 00:00:00')).toThrow(/canonical/);
    expect(rowConcept('Network')).toBe('upstream/Network@1');
  });
});
