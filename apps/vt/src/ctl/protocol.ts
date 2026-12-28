/**
 * What `vt` and its daemons agree on: the roles, verb names, the control files, the shape of a
 * reply and the exit codes. Upstream `vt`'s observable behaviour is the target (ADR-0009); this
 * module is CoSys's own.
 *
 * A daemon serves one control endpoint on 127.0.0.1. Its port and token are files in the peer's
 * directory, written by the daemon and removed when it stops. They are local working state, not
 * facts, so ADR-0001's pen rule does not cover them (ADR-0001 §4).
 *
 * @module
 */

export const ROLES = ['officer', 'keyholder', 'voter'] as const;
export type Role = (typeof ROLES)[number];

export const isRole = (x: unknown): x is Role =>
  typeof x === 'string' && (ROLES as readonly string[]).includes(x);

/** A verb name: lower case, digits and hyphens, at most 64 characters. */
export const VERB_NAME = /^[a-z0-9-]{1,64}$/;

/** The built-in verb every daemon answers: what it serves. It is never registered. */
export const VERBS_VERB = 'verbs';

export const PORT_FILE = 'ctl.port';
export const TOKEN_FILE = 'ctl.token';
export const LOCK_FILE = 'daemon.lock';
/** The daemon's storage box: a SQLite file whose tables refuse every update and delete (plan 1.2). */
export const STORE_FILE = 'store.sqlite';
/** The officer's private drafts (ADR-0007, amendment of 2026-12-11): read by no courier. */
export const DRAFTS_FILE = 'drafts.sqlite';
/** What waits at the daemon's door for a record it names, kept across restarts (ADR-0010). */
export const WAITING_FILE = 'waiting.sqlite';

export const EXIT = { PASS: 0, FAIL: 1, USAGE: 2, UNREACHABLE: 3 } as const;
export type ExitCode = (typeof EXIT)[keyof typeof EXIT];

export interface ErrorView {
  readonly name: string;
  readonly code?: string;
  readonly message?: string;
  readonly chain?: readonly string[];
}

export type Answer = Record<string, unknown>;

/** A reply as the CLI sees it: an HTTP-like status, 0 when the daemon was never reached. */
export interface Reply {
  readonly status: number;
  readonly body:
    | { readonly ok: true; readonly result: Answer; readonly ms: number }
    | { readonly ok: false; readonly error: ErrorView; readonly ms?: number };
}

/** A refusal a verb raises: its name and code are the whole answer, nothing from the input. */
export class VerbError extends Error {
  override readonly name: string;
  readonly code: string;
  constructor(name: string, code: string) {
    super(code);
    this.name = name;
    this.code = code;
  }
  view(): ErrorView {
    return { name: this.name, code: this.code, message: this.code, chain: [this.name] };
  }
}

export const argsError = (code: string): VerbError => new VerbError('VerbArgsError', code);

/** A verb that takes no arguments refuses any. */
export function noArgs(args: Answer): void {
  if (Object.keys(args).length > 0) throw argsError('unexpected-arg');
}

/** 0 answered; 3 never reached; 2 no such verb or the wrong role; 1 anything else. */
export function exitFor(reply: Reply): ExitCode {
  if (reply.status === 0) return reply.body.ok ? EXIT.FAIL : EXIT.UNREACHABLE;
  if (reply.status === 200 && reply.body.ok) return EXIT.PASS;
  const name = reply.body.ok ? undefined : reply.body.error.name;
  if (reply.status === 404 && name === 'NoSuchVerb') return EXIT.USAGE;
  if (reply.status === 400 && name === 'WrongRole') return EXIT.USAGE;
  return EXIT.FAIL;
}
