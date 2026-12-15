/**
 * Seals (ADR-27 §10.4; `seal_rule`, ADR-37 §11 as amended): a record that declares a step settled,
 * including that something did not happen. A seal counts under a rule agreed ahead of the step:
 * a quorum of named parties, a witness appointment, or a lease.
 *
 * A witness's stamp is the only clock a seal's time is read by; the signer's own stamp never is
 * (ADR-37 §11 as amended 2026-11-27, §15 call T4). A lease's window is met by witnessed time
 * (`witnessedWithin`) or an epoch seal every party co-signed, never by the time its signer wrote
 * (ADR-37 §15 as amended 2026-12-11; PLAN M63-2).
 *
 * @module
 */

export type SealRule =
  | { readonly kind: 'quorum'; readonly parties: readonly string[]; readonly need: number }
  | { readonly kind: 'witness'; readonly witnesses: readonly string[]; readonly need: number }
  | {
      readonly kind: 'lease';
      readonly lessee: string;
      readonly from: number;
      readonly until: number;
    };

/** Why a rule is malformed, or `null`. `need` runs from one to the number of parties. */
export function ruleRefusal(rule: SealRule): string | null {
  switch (rule.kind) {
    case 'quorum':
    case 'witness': {
      const who = rule.kind === 'quorum' ? rule.parties : rule.witnesses;
      if (new Set(who).size !== who.length) return `${rule.kind}: a party is named twice`;
      if (!Number.isInteger(rule.need) || rule.need < 1 || rule.need > who.length)
        return `${rule.kind}: need must run from 1 to ${who.length}`;
      return null;
    }
    case 'lease':
      return rule.until > rule.from ? null : 'lease: it must lapse after it starts';
  }
}

/** A witness rule: `need` of the declared `witnesses`. */
export type WitnessRule = Extract<SealRule, { kind: 'witness' }>;

/**
 * What produced a witness's stamp. `signed`: the witness signed a record naming the cut, as a
 * party signs (a `cosign` in the kernel). A trusted timestamp (RFC 3161) is a kind to come; how a
 * stamp counts never depends on its kind.
 */
export type StampKind = 'signed';

/**
 * A signature on a seal: who signed, and for a witness, the time it witnessed. A witness's stamp is
 * an attestation of who stamped, when, over the cut the caller read it from, whatever produced it.
 */
export interface Attestation {
  readonly by: string;
  /** The witnessed time. Read only from a witness; ignored for a quorum. */
  readonly at?: number;
  /** What produced a witness's stamp; `signed` when absent. Never read by the count. */
  readonly kind?: StampKind;
}

/** A window, from `from` until `until` (absent: it never lapses). */
export interface Window {
  readonly from: number;
  readonly until?: number;
}

/** What else bounds the stamps `witnessedWithin` counts (review of PR 728). */
export interface WitnessedOptions {
  /** The witness rule's own window: a stamp outside it counts for nothing. Absent: always. */
  readonly keeper?: Window;
  /**
   * Who never witnesses the seal: its own signer and everyone the sealed rule names, a quorum's
   * parties or a lease's lessee. No stamp of theirs counts, on their own seal or another party's,
   * even when they are witnesses: that is the writer's clock (ADR-37 §15, call T4). Fixed by the
   * rule, never by who co-signed the cut, so a seal that counted never stops counting when a party
   * co-signs it later (second review of PR 732). A caller placing a quorum's seal passes the rule's
   * parties and the seal's signer, as nep-seal reads them.
   */
  readonly parties?: readonly string[];
}

const inWindow = (w: Window, t: number): boolean =>
  t >= w.from && (w.until === undefined || t < w.until);

/**
 * Whether `need` of a witness rule's witnesses stamped inside the window from `from` until `until`
 * (absent: it never lapses) and inside the witness rule's own (`options.keeper`), each counted
 * once, never by the seal's signer or a party of the sealed rule (ADR-37 §15 as amended 2026-12-11; PLAN M63-2;
 * `witnessedWithin` in the MACER spec). Stamps only add: a seal that fell inside never falls out.
 * On a window with no start, this is exactly "the `need`-th earliest stamp is before `until`", so
 * it agrees with `sealCounts`' sealed time. *Rejected:* any one witness (one of several decides
 * alone), and the `need`-th earliest stamp checked against `from` (a stamp before the window,
 * arriving later, would move a counted seal out).
 */
export function witnessedWithin(
  rule: WitnessRule,
  stamps: readonly Attestation[],
  from: number,
  until?: number,
  options: WitnessedOptions = {},
): boolean {
  if (ruleRefusal(rule)) return false;
  const declared = new Set(rule.witnesses);
  const window: Window = until === undefined ? { from } : { from, until };
  const inside = new Set(
    stamps
      .filter((a) => declared.has(a.by) && !options.parties?.includes(a.by) && a.at !== undefined)
      .filter((a) => inWindow(window, a.at as number))
      .filter((a) => options.keeper === undefined || inWindow(options.keeper, a.at as number))
      .map((a) => a.by),
  );
  return inside.size >= rule.need;
}

/**
 * What places a lease's seal inside its window: the stamps of a witness rule's witnesses over it,
 * inside that rule's own window (`keeper`, absent: always), or an epoch seal every party co-signed
 * over the lease naming it, which reads no clock.
 */
export type Witnessed =
  | {
      readonly kind: 'stamps';
      readonly rule: WitnessRule;
      readonly stamps: readonly Attestation[];
      readonly keeper?: Window;
    }
  | { readonly kind: 'epoch' };

/** Whether a seal counts, its sealed time if it has one, and why it does not count if it does not. */
export interface SealOutcome {
  readonly counts: boolean;
  /** The sealed time: for a witness rule, the `need`-th earliest witnessed time; else undefined. */
  readonly at?: number;
  readonly reason?: string;
}

/**
 * Whether attestations make a seal count under a rule. A quorum counts at `need` distinct named
 * parties, `need` from one to their number (whether a concept asks more than half is that concept's
 * rule, as nep's request decisions do, ADR-37 §11). A witness rule counts at `need` distinct
 * declared witnesses, and its time is the latest of the earliest `need` witnessed times, so no
 * single witness can move it earlier. A lease counts when its lessee signs and `witnessed` places
 * the seal inside the lease: never the time the lessee wrote, nor a stamp the lessee made as a
 * witness.
 */
export function sealCounts(
  rule: SealRule,
  attestations: readonly Attestation[],
  witnessed?: Witnessed,
): SealOutcome {
  const bad = ruleRefusal(rule);
  if (bad) return { counts: false, reason: bad };
  switch (rule.kind) {
    case 'quorum': {
      const named = new Set(rule.parties);
      const signers = new Set(attestations.map((a) => a.by).filter((b) => named.has(b)));
      return signers.size >= rule.need
        ? { counts: true }
        : { counts: false, reason: `quorum: ${signers.size} of ${rule.need}` };
    }
    case 'witness': {
      const declared = new Set(rule.witnesses);
      const earliest = new Map<string, number>();
      for (const a of attestations) {
        if (!declared.has(a.by) || a.at === undefined) continue;
        const t = earliest.get(a.by);
        if (t === undefined || a.at < t) earliest.set(a.by, a.at);
      }
      if (earliest.size < rule.need)
        return { counts: false, reason: `witness: ${earliest.size} of ${rule.need}` };
      const times = [...earliest.values()].sort((x, y) => x - y);
      return { counts: true, at: times[rule.need - 1] as number };
    }
    case 'lease': {
      const signed = attestations.some((a) => a.by === rule.lessee);
      if (!signed) return { counts: false, reason: 'lease: the lessee did not sign' };
      if (witnessed === undefined)
        return { counts: false, reason: 'lease: no witnessed time places it in the lease' };
      const inside =
        witnessed.kind === 'epoch' ||
        witnessedWithin(witnessed.rule, witnessed.stamps, rule.from, rule.until, {
          parties: [rule.lessee],
          ...(witnessed.keeper ? { keeper: witnessed.keeper } : {}),
        });
      if (!inside) return { counts: false, reason: 'lease: not witnessed inside the lease' };
      return { counts: true };
    }
  }
}
