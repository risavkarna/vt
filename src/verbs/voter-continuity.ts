/**
 * The voter's continuity verbs (track 3): `registration-code`, in upstream's arguments, refusal
 * codes and answers (`vote-cli` `verbs/voter/continuity-verbs.ts` and workflows'
 * `resolveRegistrationCodeAvailability`, read at a8b3835).
 *
 * The registration code is what lets a voter's new device take over its registration. Upstream
 * derives it from a deterministic signature of the registrant id by the voter's identity key;
 * vt derives it the same way, with the voter's Ed25519 key, so it is reproducible from that key
 * alone and never stored.
 *
 * @module
 */

import { performance } from 'node:perf_hooks';

import { sha256Bytes as sha256, sign } from '@cosys/crypto';

import { REGISTRATION_REQUEST, key } from '../concepts';
import type { Answer } from '../ctl/protocol';
import type { Peer, Registry } from '../daemon/peer';
import { isCeremonyRequest } from '../election/ceremony';
import { liveAssociations, registrantsOf } from '../election/registrant';
import { SecretFileRefused, writeSecret } from '../secret-files';
import { networkVerbError } from './refusals';
import { voterRefusal } from './join';
import { approve, takeNotices } from './voter-ceremony';
import { networkArg, openVoterNetwork, party, pick } from './voter-reads';

const APPROVAL = ['tokenFile', 'approvalToken'];

/** Upstream's `REGISTRATION_CODE_ALPHABET` and `REGISTRATION_CODE_LENGTH`. */
export const REGISTRATION_CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const REGISTRATION_CODE_LENGTH = 10;
const DOMAIN = 'votetorrent/registration-code/v1';

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
const ms = (began: number): number => Math.round(performance.now() - began);

/** Upstream's `encodeRegistrationCodeBits`: the first 50 bits, five at a time. */
export function encodeCode(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < REGISTRATION_CODE_LENGTH * 5; i += 5) {
    let v = 0;
    for (let j = i; j < i + 5; j++) v = (v << 1) | ((bytes[j >> 3]! >> (7 - (j & 7))) & 1);
    out += REGISTRATION_CODE_ALPHABET[v];
  }
  return out;
}

/** Upstream's `deriveRegistrationCodeWith`, signed by the voter's identity key. */
export function registrationCode(registrantId: string, secret: Uint8Array): string {
  const digest = sha256(enc(`${DOMAIN}\n${registrantId}`));
  const sig = sign(digest, secret);
  const material = sha256(new Uint8Array([...enc(`${DOMAIN}/code`), ...sig]));
  return encodeCode(material);
}

type Availability =
  | { readonly kind: 'available'; readonly code: string }
  | { readonly kind: 'not-registered' | 'not-holder' | 'not-sent' }
  | { readonly kind: 'unavailable'; readonly reason: string };

async function registrationCodeVerb(peer: Peer, args: Answer): Promise<Answer> {
  const began = performance.now();
  const a = pick(args, ['network', 'codeFile', ...APPROVAL]);
  party(peer);
  const network = networkArg(a);
  if (typeof a.codeFile !== 'string') throw voterRefusal('code-file-required');
  const ok = approve(peer, a);
  try {
    const opened = await openVoterNetwork(peer, network);
    const all = await takeNotices(peer);
    const availability = ((): Availability => {
      // The voter's device key is its identity key (deviation X8).
      const heads = registrantsOf(all);
      const registrant = liveAssociations(all)
        .filter((r) => r.body.deviceKey === ok.pub)
        .map((r) => r.body.registrant)
        .find((id) => {
          const head = heads.get(id);
          const req = head && all.get(head.refs.find((x) => x.role === 'enacts')?.target ?? '');
          const request = req && all.get(req.refs.find((x) => x.role === 'decides')?.target ?? '');
          const proposal = request && all.get(request.refs[0]?.target ?? '');
          return (
            head?.body.status === 'a' &&
            (proposal?.body as { authority?: unknown } | undefined)?.authority === opened.authority
          );
        });
      if (registrant === undefined) return { kind: 'not-registered' };
      // The holder is the key the approved request carried.
      const own = all
        .records()
        .filter((r) => r.concept === key(REGISTRATION_REQUEST))
        .filter(isCeremonyRequest)
        .filter((r) => r.body.registrant === registrant);
      const holder = own[0]?.body.key;
      if (holder === undefined) return { kind: 'unavailable', reason: 'holder-key-missing' };
      if (holder !== ok.pub) return { kind: 'not-holder' };
      if (!own.some((r) => r.author === ok.me)) return { kind: 'not-sent' };
      return { kind: 'available', code: registrationCode(registrant, ok.secret) };
    })();
    if (availability.kind !== 'available')
      return {
        available: false,
        kind: availability.kind,
        reason: availability.kind === 'unavailable' ? availability.reason : null,
        ms: ms(began),
      };
    try {
      writeSecret(a.codeFile, availability.code);
    } catch (e) {
      if (e instanceof SecretFileRefused) throw networkVerbError(e.code);
      throw e;
    }
    return { available: true, codeFile: a.codeFile, ms: ms(began) };
  } finally {
    ok.secret.fill(0);
  }
}

export const VOTER_CONTINUITY_VERBS: Registry = {
  'registration-code': registrationCodeVerb,
};
