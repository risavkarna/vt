/**
 * The `vt` entry: hands argv to `runCli` and sets the exit code. A daemon started here stops on
 * SIGTERM or SIGINT as it does on the `stop` verb. An unexpected throw prints the error's name
 * alone, since a message could carry a path or a code.
 *
 * @module
 */

import { runCli } from '../cli/cli';

const io = {
  out: (text: string): void => void process.stdout.write(text),
  err: (text: string): void => void process.stderr.write(text),
};

try {
  process.exitCode = await runCli(process.argv.slice(2), io, {
    env: process.env,
    started: (daemon) => {
      for (const signal of ['SIGTERM', 'SIGINT'] as const)
        process.once(signal, () => void daemon.stop('signal'));
    },
  });
} catch (e) {
  process.stderr.write(`vt: ${e instanceof Error && e.name ? e.name : 'Error'}\n`);
  process.exitCode = 1;
}
