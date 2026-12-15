# Changelog

Every `@cosys` package is published at one version (`scripts/stage-packages.mjs`), so a version
here is the release that carries the change.

## Unreleased: the next minor release

- **`asHeld`** (`@cosys/record/as-of`): the line an as-of read by time starts with, which the apps
  write as a JSON line, `{"asHeld": …}`. A cut by stamps
  is what a device held then, read by the times its writers claimed; a read as of a seal, or of
  everything held, has none.
