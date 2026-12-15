/**
 * The personas of `docs/spec/laws.md` (plan 0.5): parties with their own keys, so the laws run
 * between people rather than between functions. Voters A to C (three is the smallest pool),
 * officers 1 to 3 at 2 of 3 per scope, keyholders 1 to 3 (one slow, one dissenting), one agent,
 * and two TSA doubles, one late and one silent.
 *
 * Keys are derived from each persona's name so a failing seed replays with the same keys. They
 * are test keys: nothing outside `test/` may use them.
 *
 * @module
 */

import {
  bytesToHex,
  sha256Bytes,
  sign,
  signingPublicKey,
  verifySignature,
  hexToBytes,
} from '@cosys/crypto';
import type { SealRule } from '@cosys/meta';

import { stampMessage, type Stamp, type Tsa } from '../../src/time/tsa';

export type Kind = 'voter' | 'officer' | 'keyholder' | 'agent' | 'tsa';
export type Behaviour = 'prompt' | 'slow' | 'dissenting' | 'late' | 'silent';

export interface Persona {
  readonly name: string;
  readonly kind: Kind;
  readonly behaviour: Behaviour;
  /** Hex Ed25519 public key. */
  readonly key: string;
  readonly secret: Uint8Array;
}

const persona = (name: string, kind: Kind, behaviour: Behaviour = 'prompt'): Persona => {
  const secret = sha256Bytes(new TextEncoder().encode(`vt test persona/${name}`));
  return { name, kind, behaviour, secret, key: bytesToHex(signingPublicKey(secret)) };
};

export const VOTERS = [
  persona('voter-a', 'voter'),
  persona('voter-b', 'voter'),
  persona('voter-c', 'voter'),
] as const;
export const OFFICERS = [
  persona('officer-1', 'officer'),
  persona('officer-2', 'officer'),
  persona('officer-3', 'officer'),
] as const;
export const KEYHOLDERS = [
  persona('keyholder-1', 'keyholder'),
  persona('keyholder-2', 'keyholder', 'slow'),
  persona('keyholder-3', 'keyholder', 'dissenting'),
] as const;
export const AGENT = persona('agent', 'agent');

/** Officers sign at 2 of 3 in every scope. */
export const OFFICER_RULE: SealRule = {
  kind: 'quorum',
  parties: OFFICERS.map((o) => o.key),
  need: 2,
};

export const signAs = (p: Persona, message: Uint8Array): string =>
  bytesToHex(sign(message, p.secret));
export const signedBy = (p: Persona, message: Uint8Array, sig: string): boolean =>
  verifySignature(hexToBytes(sig), message, hexToBytes(p.key));

/**
 * A TSA double. `late` stamps the time it answers, `lateMs` after it was asked; `silent` never
 * answers. Either way the stamp it gives is its own time, never the asker's `now`.
 */
export interface TsaDouble extends Tsa {
  readonly persona: Persona;
}

export function tsaDouble(
  name: string,
  behaviour: 'prompt' | 'late' | 'silent',
  lateMs = 30_000,
): TsaDouble {
  const p = persona(name, 'tsa', behaviour);
  return {
    persona: p,
    name,
    key: p.key,
    stamp: (digest, now) => {
      if (behaviour === 'silent') return new Promise<Stamp | null>(() => {});
      const at = behaviour === 'late' ? now + lateMs : now;
      return Promise.resolve({
        tsa: name,
        digest,
        at,
        sig: signAs(p, stampMessage(name, digest, at)),
      });
    },
  };
}

export const TSAS = [tsaDouble('tsa-late', 'late'), tsaDouble('tsa-silent', 'silent')] as const;

export const ALL = [...VOTERS, ...OFFICERS, ...KEYHOLDERS, AGENT, ...TSAS.map((t) => t.persona)];
