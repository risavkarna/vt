/**
 * Registers the `derived:` kinds (ADR-27 §3; PLAN M28-1). Importing this module is how a process
 * says it holds derived artifacts as rows; reading the shapes (`derived.ts`) registers nothing.
 * Under their own modality, `derived`, so a unit that has not decided to keep them does not start
 * accepting them because it upgraded `@cosys/record`.
 *
 * @module
 */

import { DERIVED_KIND_SPECS, DERIVED_MODALITY, DERIVED_PAYLOAD_SCHEMAS } from './derived';
import { registerKinds, withSchemas } from './kinds';

registerKinds(DERIVED_MODALITY, withSchemas(DERIVED_KIND_SPECS, DERIVED_PAYLOAD_SCHEMAS));
