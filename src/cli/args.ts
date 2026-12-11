/**
 * The flags of `vt <role> <verb> ...`, read the way upstream `vt` reads them, so one script drives
 * both. `--x v` sets x, a bare `--x` is true, `--no-x` is false, `--x=v` is inline, a repeated flag
 * collects into an array, and names are camel-cased. Values stay strings: each verb checks its
 * own. Four control flags are the command's, not the verb's: `--peer`, `--json`, `--args-json` and
 * `--timeout-ms`. Nothing read here is ever echoed back, since a word may be a secret.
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

export function readArgs(words: readonly string[]): ParsedArgs {
  let tokens;
  try {
    ({ tokens } = parseArgs({
      args: [...words],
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
