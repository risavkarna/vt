/**
 * Scripts: a list of verb calls by named parties at given times, run against a world. A script is
 * what the differential runner drives through both upstream `vt` and this one (ADR-0009), so the
 * answers it returns are the observable behaviour.
 *
 * After every step the world takes its internal steps, which are silent in the bisimulation: every
 * party collects what reached it, and the pools of an election form once every voter on its roll
 * has handed in a final vote, or at the last moment of the casting period.
 *
 * An argument written `$name.field` reads `field` from the answer saved under `name`.
 *
 * @module
 */

import { electionIn } from '../election/election';
import { finalRoll } from '../election/registration';
import { World, type Role } from '../world';
import { VERBS, formPools, type Answer, type Args } from './verbs';

export interface Step {
  readonly at: number;
  readonly as: string;
  readonly verb: string;
  readonly args?: Args;
  /** Saves the answer under this name, for later `$name.field` arguments. */
  readonly save?: string;
}

export interface Script {
  readonly parties: readonly { readonly name: string; readonly role: Role }[];
  readonly steps: readonly Step[];
}

export type Outcome =
  | { readonly step: number; readonly as: string; readonly verb: string; readonly answer: Answer }
  | { readonly step: number; readonly as: string; readonly verb: string; readonly refused: string };

function resolve(args: Args, saved: Map<string, Answer>): Args {
  const out: Record<string, string | number | boolean | undefined> = {};
  for (const [k, v] of Object.entries(args)) {
    if (typeof v === 'string' && v.startsWith('$')) {
      const [name, field] = v.slice(1).split('.');
      const got = saved.get(name ?? '')?.[field ?? ''];
      if (got === undefined) throw new Error(`${v} is not a saved answer`);
      out[k] = got as string | number | boolean;
    } else out[k] = v;
  }
  return out;
}

/** The internal steps: settle, then form any pool that is due. */
async function internal(w: World): Promise<void> {
  await w.settle();
  for (const [electionId, queue] of [...w.pool.entries()]) {
    const reader = queue[0]?.author;
    if (!reader) continue;
    const log = await w.log(reader);
    const e = electionIn(log, electionId);
    if (!e) continue;
    const roll = finalRoll(log, e, electionId) ?? [];
    const handedIn = new Set(queue.map((f) => f.author));
    const everyone = roll.length > 0 && roll.every((v) => handedIn.has(v));
    if (everyone || w.now >= e.castingCloses - 1) {
      const now = w.now;
      w.now = Math.min(Math.max(now, e.castingOpens), e.castingCloses - 1);
      await formPools(w, electionId, reader);
      w.now = now;
      await w.settle();
    }
  }
}

/**
 * Runs a script and returns one outcome per step. A refused step does not stop the script. Pass a
 * world to look at the parties' stores afterwards. `onStep` (benchmarks) is called after each
 * step with its index and wall time in milliseconds, internal settling included in the next
 * step's span by construction of the loop below: the clock starts before the verb and the
 * hook fires after settling, so a step's time carries the settle it provoked.
 */
export async function run(
  script: Script,
  w = new World(script.parties),
  opts: { readonly onStep?: (index: number, ms: number) => void } = {},
): Promise<Outcome[]> {
  const saved = new Map<string, Answer>();
  const out: Outcome[] = [];
  let last = -Infinity;
  for (const [i, s] of script.steps.entries()) {
    if (s.at < last) throw new Error(`step ${i} goes back in time`);
    last = s.at;
    w.now = s.at;
    const began = performance.now();
    const base = { step: i, as: s.as, verb: s.verb };
    try {
      const role = (() => {
        const names = (['officer', 'keyholder', 'voter', 'tsa'] as const).filter((r) =>
          w.names(r).includes(s.as),
        );
        if (names.length === 0) throw new Error(`no party ${s.as}`);
        return names[0] as Role;
      })();
      const verb = s.verb === 'verbs' ? null : VERBS[role][s.verb];
      if (s.verb !== 'verbs' && !verb) throw new Error(`${role} has no verb ${s.verb}`);
      const answer = verb
        ? await verb(w, s.as, resolve(s.args ?? {}, saved))
        : { role, verbs: Object.keys(VERBS[role]).sort() };
      if (s.save) saved.set(s.save, answer);
      out.push({ ...base, answer });
    } catch (err) {
      out.push({ ...base, refused: err instanceof Error ? err.message : String(err) });
    }
    await internal(w);
    opts.onStep?.(i, Math.round(performance.now() - began));
  }
  return out;
}
