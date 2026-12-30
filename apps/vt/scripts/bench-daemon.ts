/**
 * One daemon of the network bench in a process of its own, in the test posture its in-process
 * daemons have: `vt <role> start` gives that posture to an officer alone, and a peer without it
 * refuses the officers a test party admits at once.
 *
 *   npx tsx scripts/bench-daemon.ts keyholder <label> <party> <peer dir> <relay env>
 *
 * @module
 */

import type { Role } from '../src/ctl/protocol';
import { runDaemon } from '../src/daemon/main';

const [role, label, party, peerDir, relayEnv] = process.argv.slice(2) as [
  Role,
  string,
  string,
  string,
  string,
];
const daemon = await runDaemon(
  {
    role,
    label,
    party,
    peerDir,
    relayEnv,
    posture: 'test',
    acceptTokenAttestations: true,
    relayReadyMs: 10_000,
  },
  { out: (line) => void process.stdout.write(`${line}\n`), exit: (code) => process.exit(code) },
);
process.once('SIGTERM', () => void daemon?.stop('bench'));
