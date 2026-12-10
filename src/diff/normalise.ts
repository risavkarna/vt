/**
 * Normalisation (ADR-0009): what neither side chooses is removed before two answers are compared.
 *
 * - Random ids (long hex or base58 strings, and `peerId8` tails) are replaced by `#1`, `#2`, ... in
 *   the order each is first shown. One `Names` is kept per side across a whole script, so the
 *   bijection is fixed by first showing, as ADR-0009 asks.
 * - Bookkeeping times (keys ending in `At`) keep only their order within the answer.
 * - Measurements (keys ending in `Ms` or `Mb`, and `ms`) are dropped: they are how long or how much,
 *   which neither side chooses. Times a person or script chooses are arguments, not answers, and
 *   are kept.
 *
 * @module
 */

const RANDOM = /^(?:[0-9a-f]{32,}|[1-9A-HJ-NP-Za-km-z]{40,})$/;
const MEASUREMENT = /(?:Ms|Mb)$|^ms$/;
const BOOKKEEPING_TIME = /At$/;

/** The bijection from one side's random ids to stable names. */
export class Names {
  private readonly seen = new Map<string, string>();
  name(id: string): string {
    let n = this.seen.get(id);
    if (!n) {
      n = `#${this.seen.size + 1}`;
      this.seen.set(id, n);
    }
    return n;
  }
}

function timeOf(v: unknown): number | null {
  if (typeof v === 'number') return v;
  if (typeof v === 'string') {
    const t = Date.parse(v);
    return Number.isNaN(t) ? null : t;
  }
  return null;
}

/** Collects every bookkeeping time in the answer, so each can be replaced by its rank. */
function times(x: unknown, out: number[]): void {
  if (Array.isArray(x)) for (const y of x) times(y, out);
  else if (x !== null && typeof x === 'object')
    for (const [k, v] of Object.entries(x)) {
      const t = BOOKKEEPING_TIME.test(k) ? timeOf(v) : null;
      if (t !== null) out.push(t);
      else times(v, out);
    }
}

export function normalise(answer: unknown, names: Names): unknown {
  const all: number[] = [];
  times(answer, all);
  const ranks = [...new Set(all)].sort((a, b) => a - b);
  const walk = (x: unknown, key?: string): unknown => {
    if (Array.isArray(x)) return x.map((y) => walk(y));
    if (x !== null && typeof x === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(x)) {
        if (MEASUREMENT.test(k)) continue;
        out[k] = walk(v, k);
      }
      return out;
    }
    if (key && BOOKKEEPING_TIME.test(key)) {
      const t = timeOf(x);
      if (t !== null) return `t${ranks.indexOf(t)}`;
    }
    if (typeof x === 'string' && (RANDOM.test(x) || key === 'peerId8')) return names.name(x);
    return x;
  };
  return walk(answer);
}
