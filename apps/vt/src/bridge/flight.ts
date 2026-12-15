/**
 * The Flight sidecar's addon door (ADR-0010 amendment of 2026-12-15, issue #852 step 4): the
 * vt CLI loads `native/flight`'s addon and parks on `flight serve`, the server itself living
 * in `native/flight-core`. Built with `npm run flight-addon -w vt`; `loadFlightAddon` is null
 * where it is not built, and the CLI refuses to serve then. The token travels from the
 * operator's 0600 file to the addon and is never printed.
 *
 * @module
 */

import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface FlightAddon {
  /** Starts the sidecar over `dir` on `port` (0 = OS-assigned); resolves to the ready line. */
  flightServe(dir: string, port: number, tokenHex: string): Promise<string>;
}

export const DEFAULT_ADDON = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  'native',
  'flight',
  'vt-flight.node',
);

/** The Flight addon at `env.VT_FLIGHT_ADDON` or the default build; null when neither is there. */
export function loadFlightAddon(
  env: Readonly<Record<string, string | undefined>> = process.env,
): FlightAddon | null {
  const path = env['VT_FLIGHT_ADDON'] ?? DEFAULT_ADDON;
  if (!existsSync(path)) return null;
  return createRequire(import.meta.url)(path) as FlightAddon;
}
