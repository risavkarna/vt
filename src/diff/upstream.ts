/**
 * Drives upstream `vt` from its built clone (plan 0.1), never from this tree: the path to its
 * `dist/bin/vt.js` is an argument. A daemon is started with `vt <role> start`, is ready once its
 * `ctl.port` file exists (upstream writes it last), and is called with `vt <role> <verb> --peer`.
 * Upstream prints a verb's result as JSON on stdout with exit 0, or `{ error }` on stderr with a
 * non-zero exit (0 PASS, 1 FAIL, 2 usage, 3 unreachable).
 *
 * @module
 */

import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

export type UpstreamRole = 'officer' | 'keyholder' | 'voter';

export interface Reply {
  readonly code: number;
  readonly answer: unknown;
}

/** Upstream's peer labels: the officer, one keyholder (`kh-` labels), one voter. */
export const LABEL: Readonly<Record<UpstreamRole, string>> = {
  officer: 'officer',
  keyholder: 'kh-a',
  voter: 'voter-a',
};

export class Upstream {
  /**
   * @param vt upstream's `dist/bin/vt.js`
   * @param relay an absolute path to a `relay.env`
   * @param partyDir an absolute directory outside every repository; its basename is the party id
   */
  constructor(
    readonly vt: string,
    readonly relay: string,
    readonly partyDir: string,
    readonly party: string,
  ) {}

  peer(role: UpstreamRole): string {
    return join(this.partyDir, LABEL[role]);
  }

  async start(role: UpstreamRole, readyMs = 120_000): Promise<void> {
    mkdirSync(this.partyDir, { recursive: true, mode: 0o700 });
    const dir = this.peer(role);
    const child = spawn(
      process.execPath,
      [this.vt, role, 'start', '--state', dir, '--relay', this.relay, '--party', this.party],
      { detached: true, stdio: 'ignore' },
    );
    child.unref();
    const until = Date.now() + readyMs;
    while (!existsSync(join(dir, 'ctl.port'))) {
      if (Date.now() > until) throw new Error(`upstream ${role} daemon not ready in ${readyMs} ms`);
      await new Promise((r) => setTimeout(r, 500));
    }
  }

  call(role: UpstreamRole, verb: string, args?: Record<string, unknown>): Promise<Reply> {
    const argv = [this.vt, role, verb, '--peer', this.peer(role)];
    if (args) argv.push('--args-json', JSON.stringify(args));
    return new Promise((resolve) => {
      execFile(process.execPath, argv, { timeout: 120_000 }, (err, stdout, stderr) => {
        const code = err ? (typeof err.code === 'number' ? err.code : 1) : 0;
        const text = (code === 0 ? stdout : stderr).trim().split('\n')[0] ?? '';
        let answer: unknown = text;
        try {
          answer = JSON.parse(text);
        } catch {
          // a plain line stays a string
        }
        resolve({ code, answer });
      });
    });
  }

  async stop(role: UpstreamRole): Promise<void> {
    await this.call(role, 'stop');
  }
}
