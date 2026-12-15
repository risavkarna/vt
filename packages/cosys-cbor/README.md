# @cosys/cbor

[CBOR.js](https://github.com/cyberphone/CBOR.js) (`cbor-core` on npm) under the CoSys name, with TypeScript types for the part of its API our codecs use. Its encoder writes the deterministic encoding of RFC 8949 §4.2.1, and its decoder refuses any other encoding.

The code is CBOR.js's, unchanged: the published package carries the npm build of `cbor-core` 1.0.22 in `vendor/cbor-core/` and adds only the types, so it has no dependencies. It does not depend on `cbor-core` from npm, because every published `cbor-core` also depends on the `npm` package itself.

```ts
import { CBOR } from '@cosys/cbor';

const bytes = CBOR.Map().set(CBOR.Int(1), CBOR.String('a')).encode(); // a1 01 61 61
const item = CBOR.decode(bytes); // throws on an encoding that is not deterministic
item.toDiagnostic(false); // '{1:"a"}'
```

## Licences

This package is licensed under the Apache License 2.0 (`LICENSE`). CBOR.js, in `vendor/cbor-core/`, is licensed under the MIT License, Copyright (c) 2023 Anders Rundgren (`vendor/cbor-core/LICENSE`).
