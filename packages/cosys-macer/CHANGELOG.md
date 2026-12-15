# Changelog

Every `@cosys` package is published at one version (`scripts/stage-packages.mjs`), so a version
here is the release that carries the change.

## Unreleased: the next minor release (breaking, while 0.x)

- **`SealTerms`' witness is a set with a count**: `{ $: 'witness', need, witnesses }` in place of
  `{ $: 'witness', witness }`. A seal rule appoints several witnesses and needs `need` of them, so a
  `witnessed_time` rule can name timestamp authorities, and no one of several decides alone. The
  validator asks the witnesses to be a set and `need` to run from one to their number. `seal_rule`'s
  encoding changes with it; no row of it exists before the test release.
