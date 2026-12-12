/**
 * Loaded with `--import` into each daemon the differential runner starts, on both sides: a call to
 * any `.example` host (a bridge a script names) goes to the loopback bridges the runner serves
 * (`bridge.ts`), path kept, so no script reaches the internet. Every other call is untouched.
 */
const target = process.env.VT_DIFF_BRIDGE;
if (target) {
  const real = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(href);
    return url.hostname.endsWith('.example')
      ? real(`${target}${url.pathname}${url.search}`, init)
      : real(input, init);
  };
}
