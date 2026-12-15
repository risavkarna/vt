/**
 * CBOR.js ships no type declarations. Its types are in `types.ts`; `index.ts` gives the module its
 * type there, so this declares it only so that `tsc` accepts the import.
 */
declare module 'cbor-core' {
  const CBOR: unknown;
  export default CBOR;
}
