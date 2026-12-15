# VoteTorrent's schema, for reading

A copy of VoteTorrent's Quereus schemas (`.qsql`) and nothing else, from
[gotchoices/votetorrent](https://github.com/gotchoices/votetorrent), branch `feat/VoterConnectNetwork`,
commit `a8b383517f05eae0b6556ae531320da9432f8324` (7 December 2026). Taken at Risav's request on
10 December 2026, so CoSys `vt` (`apps/vt/`) can read the schema it is bisimilar to and translate
from, without a clone.

| Path (as upstream lays it out) | What it is |
| --- | --- |
| `packages/vote-core/schema/votetorrent.qsql` | The current schema |
| `packages/vote-engine/test/fixtures/schema-snapshots/votetorrent-schema-v1.qsql` | Schema version 1, kept upstream for the upgrade test |
| `packages/vote-engine/test/fixtures/schema-snapshots/votetorrent-schema-v2.qsql` | Schema version 2 |

The files are byte for byte upstream's and are never edited here. This is not one of tda's inlined
upstreams (`upstream.json`): nothing builds or imports it, and no tda or vt code may load it at run
time. vt reads it to write its concept declarations and the translation T (apps/vt ADR-0009).

**Licence.** MIT, as `packages/vote-core/package.json` and `packages/vote-engine/package.json` declare
(author Nathan Allan). Upstream has no licence file at its root.

**Refreshing.** Upstream is splitting registration into its own schema. When that lands, copy every
`.qsql` under `packages/` again at the new commit, keep upstream's paths, and update the commit
above in the same commit as the copy:

```sh
git -C <votetorrent clone> checkout <commit>
cd <votetorrent clone> && find packages -name '*.qsql' -not -path '*/node_modules/*' -not -name 'test-schema.qsql'
```

`packages/vote-engine/test/test-schema.qsql`, a 22-line test table, is left out.
