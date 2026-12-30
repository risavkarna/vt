/**
 * The flags of `vt <role> <verb> ...`, read the way upstream `vt` reads them, so one script drives
 * both. `--x v` sets x, a bare `--x` is true, `--no-x` is false, `--x=v` is inline, a repeated flag
 * collects into an array, and names are camel-cased. Values stay strings: each verb checks its
 * own. A value may start with one dash, as one in 64 random base64url codes does (X15), but `-n`
 * is always a short option, and refused. Four control flags are the command's, not the verb's:
 * `--peer`, `--json`, `--args-json` and `--timeout-ms`. Nothing read here is ever echoed back, since
 * a word may be a secret.
 *
 * @module
 */

import { parseArgs } from 'node:util';

export type ArgsRefusal =
  | 'positional'
  | 'short-option'
  | 'bad-flag-name'
  | 'duplicate-arg'
  | 'args-json-shape'
  | 'timeout-shape'
  | 'missing-value';

export interface Control {
  peer?: string;
  json: boolean;
  timeoutMs?: number;
}

export type ParsedArgs =
  | { readonly ok: true; readonly control: Control; readonly args: Record<string, unknown> }
  | { readonly ok: false; readonly reason: ArgsRefusal };

const CONTROL = {
  peer: { type: 'string' },
  json: { type: 'boolean' },
  'args-json': { type: 'string' },
  'timeout-ms': { type: 'string' },
} as const;

const FLAG = /^[a-z][a-z0-9-]{0,63}$/;
const camel = (s: string): string => s.replace(/-([a-z])/g, (_m, c: string) => c.toUpperCase());
const isPlain = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * The words with each value that starts with one dash joined to its flag, `--x -abc` as `--x=-abc`:
 * `parseArgs` would split `-abc` into short options. `-n`, `--word`, and a dash word after a flag
 * that takes no value (`--json`, `--no-x`) stay as they are.
 */
function joinDashValues(words: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!;
    const next = words[i + 1];
    out.push(word);
    if (word === '--') return [...out, ...words.slice(i + 1)];
    if (next === undefined || !word.startsWith('--')) continue;
    const name = word.slice(2);
    if (Object.hasOwn(CONTROL, name)) {
      // `parseArgs` gives a control flag its value, whatever the word looks like.
      if (name !== 'json') {
        out.push(next);
        i++;
      }
    } else if (FLAG.test(name) && !name.startsWith('no-') && /^-[^-]./s.test(next)) {
      out[out.length - 1] = `${word}=${next}`;
      i++;
    }
  }
  return out;
}

export function readArgs(words: readonly string[]): ParsedArgs {
  let tokens;
  try {
    ({ tokens } = parseArgs({
      args: joinDashValues(words),
      options: CONTROL,
      strict: false,
      allowPositionals: true,
      tokens: true,
    }));
  } catch {
    return { ok: false, reason: 'bad-flag-name' };
  }
  const control: Control = { json: false };
  const args: Record<string, unknown> = {};
  let argsJson: string | undefined;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === undefined) break;
    if (t.kind !== 'option') return { ok: false, reason: 'positional' };
    if (!t.rawName.startsWith('--')) return { ok: false, reason: 'short-option' };
    if (Object.hasOwn(CONTROL, t.name)) {
      if (t.name === 'json') {
        if (t.value !== undefined) return { ok: false, reason: 'bad-flag-name' };
        control.json = true;
        continue;
      }
      if (typeof t.value !== 'string') return { ok: false, reason: 'missing-value' };
      if (t.name === 'peer') control.peer = t.value;
      else if (t.name === 'args-json') argsJson = t.value;
      else {
        const n = /^\d{1,8}$/.test(t.value) ? Number(t.value) : 0;
        if (n < 1 || n > 86_400_000) return { ok: false, reason: 'timeout-shape' };
        control.timeoutMs = n;
      }
      continue;
    }
    if (!FLAG.test(t.name)) return { ok: false, reason: 'bad-flag-name' };
    let name = t.name;
    let value: unknown = true;
    const next = tokens[i + 1];
    if (t.value !== undefined) value = t.value;
    else if (next?.kind === 'positional') {
      value = next.value;
      i++;
    } else if (name.startsWith('no-')) {
      name = name.slice(3);
      if (name === '') return { ok: false, reason: 'bad-flag-name' };
      value = false;
    }
    const key = camel(name);
    args[key] = Object.hasOwn(args, key) ? ([] as unknown[]).concat(args[key], [value]) : value;
  }
  if (argsJson !== undefined) {
    let extra: unknown;
    try {
      extra = JSON.parse(argsJson);
    } catch {
      return { ok: false, reason: 'args-json-shape' };
    }
    if (!isPlain(extra)) return { ok: false, reason: 'args-json-shape' };
    for (const [k, v] of Object.entries(extra)) {
      if (Object.hasOwn(args, k)) return { ok: false, reason: 'duplicate-arg' };
      args[k] = v;
    }
  }
  return { ok: true, control, args };
}
