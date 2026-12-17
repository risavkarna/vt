// Compares two V8 heap snapshots by constructor: `node scripts/heap-diff.mjs small.heapsnapshot
// large.heapsnapshot <voters added>`. Prints the constructors whose self size grew most, with the
// count and bytes each added per voter. A benchmark aid, not a test.

import { readFileSync } from 'node:fs';

function summarise(path) {
  const snap = JSON.parse(readFileSync(path, 'utf8'));
  const f = snap.snapshot.meta.node_fields;
  const types = snap.snapshot.meta.node_types[0];
  const width = f.length;
  const [ti, ni, si] = ['type', 'name', 'self_size'].map((k) => f.indexOf(k));
  const by = new Map();
  const nodes = snap.nodes;
  for (let i = 0; i < nodes.length; i += width) {
    const type = types[nodes[i + ti]];
    const name =
      type === 'object' || type === 'closure' ? snap.strings[nodes[i + ni]] : `(${type})`;
    const e = by.get(name) ?? { count: 0, bytes: 0 };
    e.count++;
    e.bytes += nodes[i + si];
    by.set(name, e);
  }
  return by;
}

const [a, b, added] = process.argv.slice(2);
const small = summarise(a);
const large = summarise(b);
const per = Number(added);
const rows = [...large].map(([name, e]) => {
  const s = small.get(name) ?? { count: 0, bytes: 0 };
  return {
    name,
    count: (e.count - s.count) / per,
    bytes: (e.bytes - s.bytes) / per,
    total: e.bytes,
  };
});
rows.sort((x, y) => y.bytes - x.bytes);
const total = rows.reduce((t, r) => t + r.bytes, 0);
console.log(`per voter: ${(total / 1024).toFixed(1)} KB of self size`);
console.log('constructor                               objects/voter   bytes/voter   share');
for (const r of rows.slice(0, 25))
  console.log(
    `${r.name.slice(0, 40).padEnd(40)} ${r.count.toFixed(1).padStart(14)} ${r.bytes.toFixed(0).padStart(13)} ${((100 * r.bytes) / total).toFixed(1).padStart(6)}%`,
  );
