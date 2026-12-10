#!/usr/bin/env node
// A stand-in for upstream's dist/bin/vt.js in tests: the same start, ready and call protocol, with
// fixed verb lists. It is not upstream code and serves no workflow.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [role, verb, ...rest] = process.argv.slice(2);
const flag = (name) => rest[rest.indexOf(name) + 1];
const VERBS = {
  officer: ['approve', 'create-election', 'found', 'readback', 'stop'],
  keyholder: ['readback', 'release', 'stop'],
  voter: ['cast', 'readback', 'register', 'stop'],
};
if (verb === 'start') {
  const dir = flag('--state');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'ctl.port'), '1');
  process.exit(0);
}
const dir = flag('--peer');
if (!existsSync(join(dir, 'ctl.port'))) {
  process.stderr.write('{"error":{"name":"Unreachable"}}\n');
  process.exit(3);
}
if (verb === 'verbs') process.stdout.write(JSON.stringify({ role, verbs: VERBS[role] }) + '\n');
else if (verb === 'stop') process.stdout.write('{}\n');
else if (verb === 'readback')
  process.stdout.write(
    JSON.stringify({
      role,
      label: dir.split('/').pop(),
      peerId8: 'kwbsK8Ub',
      rssMb: 263,
      uptimeMs: 5,
    }) + '\n',
  );
else {
  process.stderr.write('{"error":{"name":"NoSuchVerb"}}\n');
  process.exit(2);
}
