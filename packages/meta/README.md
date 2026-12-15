# @cosys/meta

The SDK for MACER and MAVEN (CoSys ADR-42).
No dependencies.

- **MACER** (ADR-37): `Concept`, `Rec`, `Registry`; `PenLog` and `penGuard` (pen only, §15);
  archetype merges and `needsSeal`; time-based MACER in `time` (strike-outs, windows, private drafts).
- **MAVEN** (ADR-41): `Model`, `View`, `read`, `readAsOf`; the kernel signature `KERNEL` with its 21
  operations; seals (`sealCounts`); natural transformations in `nat`.
- **Laws**: `forAll` with a seed and shrinking, and `mergeLaws`, `orderFree`, `penLaw`,
  `monotoneView`, `naturality`, `doors`. Small generators are in `src/testing.ts`.

```ts
import { gen, latestMerge, mergeLaws } from '@cosys/meta';

// One id names one record, so the id is drawn with its content.
mergeLaws('latest', latestMerge<number>(), (r) => {
  const stamp = gen.int(1, 3)(r);
  const value = gen.int(0, 2)(r);
  return { stamp, id: `${stamp}:${value}`, value };
});
```

In the CoSys repository, `npm run meta:test` runs its tests.
