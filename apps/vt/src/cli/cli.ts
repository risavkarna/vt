/**
 * `vt`: the command line. `vt <role> start ...` runs a daemon here; every other
 * `vt <role> <verb> --peer <dir> ...` is one call to a running daemon, printed as upstream prints
 * it: the answer as one JSON line on stdout and exit 0, or the error on stderr and the exit code
 * the reply maps to (`protocol.ts`).
 *
 * How a call reaches the daemon is a parameter: over the control endpoint by default, or straight
 * into the handler for the in-process door. The doors law (C3) runs one input through both.
 *
 * @module
 */

import { resolve } from 'node:path';

import { callDaemon } from '../ctl/client';
import {
  EXIT,
  VERB_NAME,
  exitFor,
  isRole,
  type ExitCode,
  type Reply,
  type Role,
} from '../ctl/protocol';
import { runDaemon, type Daemon } from '../daemon/main';
import { StartRefused, readStartArgs } from '../daemon/start-args';
import { readArgs } from './args';

export interface Io {
  out(text: string): void;
  err(text: string): void;
}

export type Caller = (
  dir: string,
  role: Role,
  verb: string,
  args: Record<string, unknown>,
  timeoutMs?: number,
) => Promise<Reply>;

export interface CliOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly call?: Caller;
  /** Called with the daemon a `start` booted, so the bin can wire signals to it. */
  readonly started?: (d: Daemon) => void;
  readonly exit?: (code: ExitCode) => void;
}

export const USAGE = `usage: vt <role> <verb> [--flag value ...]

roles:
  officer     runs the network and the election
  keyholder   holds a share of the election key
  voter       registers and votes

forms:
  vt <role> start --state <dir> --relay <relay.env> --party <id>
  vt <role> <verb> --peer <dir> [--json] [--timeout-ms N] [--args-json <json>] [--<name> <value> ...]
  vt <role> verbs --peer <dir>    what the daemon at <dir> serves

exit codes: 0 ok, 1 failed, 2 usage, 3 daemon unreachable
`;

const HELP = new Set(['help', '--help', '-h']);

export async function runCli(
  argv: readonly string[],
  io: Io,
  opts: CliOptions = {},
): Promise<ExitCode> {
  const [first, verb, ...rest] = argv;
  if (first === undefined) {
    io.err(USAGE);
    return EXIT.USAGE;
  }
  if (HELP.has(first)) {
    io.out(USAGE);
    return EXIT.PASS;
  }
  if (!isRole(first)) {
    io.err('vt: unknown command (see vt --help)\n');
    return EXIT.USAGE;
  }
  const role = first;
  if (verb === undefined || HELP.has(verb)) {
    (verb === undefined ? io.err : io.out)(USAGE);
    return verb === undefined ? EXIT.USAGE : EXIT.PASS;
  }
  if (!VERB_NAME.test(verb)) {
    io.err('vt: invalid verb name (see vt <role> --help)\n');
    return EXIT.USAGE;
  }
  const parsed = readArgs(rest);
  if (!parsed.ok) {
    io.err(`vt: bad arguments (${parsed.reason})\n`);
    return EXIT.USAGE;
  }
  if (verb === 'start') return start(role, parsed.args, io, opts);
  const peer = parsed.control.peer ?? opts.env?.['VT_PEER'];
  if (!peer) {
    io.err('vt: --peer <dir> is required (or set VT_PEER)\n');
    return EXIT.USAGE;
  }
  // An approval token file is named by its absolute path; the command line never reads it.
  const args = { ...parsed.args };
  if (Object.hasOwn(args, 'tokenFile')) {
    const file = args['tokenFile'];
    if (typeof file !== 'string') {
      io.err('vt: approval token refused (token-flag-shape)\n');
      return EXIT.FAIL;
    }
    args['tokenFile'] = resolve(file);
  }
  const call = opts.call ?? callDaemon;
  const reply = await call(resolve(peer), role, verb, args, parsed.control.timeoutMs);
  return render(reply, parsed.control.json, io);
}

/** Prints a reply as the command line shows it, and gives its exit code. */
export function render(reply: Reply, json: boolean, io: Io): ExitCode {
  const code = exitFor(reply);
  const body = reply.body;
  if (code === EXIT.PASS && body.ok) {
    io.out(`${JSON.stringify(json ? body : body.result)}\n`);
    return code;
  }
  io.err(`${JSON.stringify({ error: body.ok ? { name: 'BadResponse' } : body.error })}\n`);
  if (json) io.out(`${JSON.stringify(body)}\n`);
  return code;
}

async function start(
  role: Role,
  args: Record<string, unknown>,
  io: Io,
  opts: CliOptions,
): Promise<ExitCode> {
  let options;
  try {
    // The harness starts a whole run on one stack (`VT_STACK`, `test/diff/sides.ts`); a script's
    // own `--stack` wins when it gives one.
    const withStack =
      args['stack'] === undefined && opts.env?.['VT_STACK'] !== undefined
        ? { ...args, stack: opts.env['VT_STACK'] }
        : args;
    options = readStartArgs(role, withStack);
  } catch (e) {
    if (!(e instanceof StartRefused)) throw e;
    io.err(`vt: ${role} start refused (${e.code})\n`);
    io.out(`VT-DAEMON-BOOT-FAILED role=${role} peer=? token=usage\n`);
    return EXIT.USAGE;
  }
  io.out(`VT-DAEMON-POSTURE party=${options.party} posture=${options.posture}\n`);
  let code: ExitCode = EXIT.PASS;
  const daemon = await runDaemon(options, {
    out: (line) => io.out(`${line}\n`),
    exit: (c) => {
      code = c;
      opts.exit?.(c);
    },
  });
  if (!daemon) return code === EXIT.PASS ? EXIT.FAIL : code;
  opts.started?.(daemon);
  await daemon.stopped;
  return code;
}
