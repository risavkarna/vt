# @cosys/macer

The MACER records in TypeScript: each record type with its CBOR codec, its JSON form and its validity check. The types and codecs are generated from the Lean declarations of MACER, the same declarations the CDDL schema and the Rust crate come from, and they reproduce the shared test vectors byte for byte, both ways.

```ts
import { decode, encode, MetatypeCodec } from '@cosys/macer';

const bytes = encode(MetatypeCodec, { $: 'temporal' }); // 82 00 a0
decode(MetatypeCodec, bytes); // { $: 'temporal' }
MetatypeCodec.valid({ $: 'temporal' }); // true
MetatypeCodec.toJson({ $: 'temporal' }); // { $: 'temporal' }
```

`decode` refuses bytes that are not the one deterministic encoding of a value, and throws a `MacerError` naming what it refused. `CONCEPTS` maps each concept's `name@version` to its codec.

This package is licensed under the Apache License 2.0 (`LICENSE`). It depends on `@cosys/cbor`.
