/**
 * Registers the `pay:` kinds (ADR-28 §11, call 3; PLAN M31-4). Importing this module is how a
 * process says it holds payment rows: the health apps (the patient's request, the clinic's
 * co-signature), SOMA (a payer's pay card, ADR-25 §2 as amended 2026-11-05), and the request-to-pay
 * bridge. Reading the shapes (`pay.ts`) registers nothing.
 *
 * Registered under their own modality, `pay`, as the bridge's are under `bridge`, so an app that
 * has not decided to hold payment rows does not start accepting them because it upgraded
 * `@cosys/record`.
 *
 * @module
 */

import { registerKinds, withSchemas } from './kinds';
import { PAY_KIND_SPECS, PAY_MODALITY, payRequestSchema, payStatusSchema } from './pay';

registerKinds(
  PAY_MODALITY,
  withSchemas(PAY_KIND_SPECS, { 'pay:request': payRequestSchema, 'pay:status': payStatusSchema }),
);
