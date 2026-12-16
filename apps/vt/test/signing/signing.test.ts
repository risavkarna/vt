/**
 * Plan 1.5: every shared record is signed over deterministic CBOR with a domain tag, checked on
 * arrival at every party, and a reserved record is never signed by an agent key alone.
 * Laws A1 (signed), A3 and H1 (agents draft, people sign), C5 and H4 (checked at every door).
 */

import { gen } from '@cosys/meta';
import { describe, expect, it } from 'vitest';

import { ELECTION, REGISTRATION_REQUEST, WITNESS_STAMP, key } from '../../src/concepts';
import { record } from '../../src/records';
import { bytesToHex } from '@cosys/crypto';

import { Directory, Signer, cborOf, signatureRefusal, signedBytes } from '../../src/signing';
import { stampMessage } from '../../src/time/tsa';
import { World, addressOf } from '../../src/world';
import { forAll, keeps } from '../support/law';

const draft = (
  author: string,
  concept = key(REGISTRATION_REQUEST),
  body: unknown = { election: 'e1' },
) => record({ concept, author, stamp: 5, entity: 'e1/roll', body });

function pair(kind: 'person' | 'agent' = 'person') {
  const s = new Signer('ana', kind);
  const dir = new Directory();
  dir.add('ana', s.key, kind);
  return { s, dir };
}

describe('the signed bytes', () => {
  keeps(
    'A1',
    'encode a fixed record to fixed bytes, and the same bytes whatever the key order',
    () => {
      // RFC 8949 §4.2.1: map keys sorted by their encoded bytes, shortest integer forms, UTF-8 text.
      const fixed = {
        id: 'x',
        concept: 'c@1',
        author: 'ana',
        stamp: 5,
        entity: 'e',
        refs: [{ role: 'strikes', to: 'y' }],
        body: { n: -3, ok: true, s: 'नेपाल' },
      };
      expect(bytesToHex(cborOf(fixed).encode())).toBe(
        'a7626964617864626f6479a3616e2261736fe0a4a8e0a587e0a4aae0a4bee0a4b2626f6bf5647265667381a262746f617964726f6c6567737472696b6573657374616d700566617574686f7263616e6166656e74697479616567636f6e6365707463634031',
      );
      forAll(
        'key order',
        gen.array(gen.int(0, 1_000_000), 6),
        (xs) => {
          const obj = Object.fromEntries(xs.map((x, i) => [`k${i}`, x]));
          const reversed = Object.fromEntries(Object.entries(obj).reverse());
          const a = cborOf(obj).encode();
          const b = cborOf(reversed).encode();
          return a.length === b.length && a.every((v, i) => v === b[i]);
        },
        { runs: 100 },
      );
    },
  );

  it('refuse floats and null, which the profile keeps out', () => {
    expect(() => cborOf({ x: 1.5 })).toThrow(/floats/);
    expect(() => cborOf({ x: null })).toThrow(/null/);
  });

  keeps(
    'A3',
    'start with the domain tag and cover concept, entity and content, so a record signature is never a TSA stamp signature',
    () => {
      const { s, dir } = pair();
      const r = s.sign(draft('ana'));
      expect(new TextDecoder().decode(signedBytes(r).slice(0, 17))).toBe('cosys-vt/record/1');
      const stamp = stampMessage('ana', r.id, 5);
      expect(signedBytes(r)).not.toEqual(stamp);
      expect(signatureRefusal(dir, r)).toBeNull();
    },
  );
});

describe('arrival checks (C5, H4)', () => {
  keeps(
    'C5',
    'a record is checked before it is stored: signed admitted; unsigned, unknown, altered and impostor refused',
    () => {
      const { s, dir } = pair();
      const r = s.sign(draft('ana'));
      expect(signatureRefusal(dir, r)).toBeNull();
      expect(signatureRefusal(dir, draft('ana'))).toBe('unsigned');
      expect(signatureRefusal(dir, new Signer('bo', 'person').sign(draft('bo')))).toBe(
        'unknown author bo',
      );
      expect(signatureRefusal(dir, { ...r, body: { election: 'e2' } })).toBe(
        'id is not the hash of its content',
      );
      const altered = draft('ana', key(REGISTRATION_REQUEST), { election: 'e2' });
      expect(signatureRefusal(dir, { ...altered, sig: r.sig })).toBe('bad signature');
      const impostor = new Signer('ana', 'person');
      expect(signatureRefusal(dir, impostor.sign(draft('ana')))).toBe('bad signature');
    },
  );

  it('a child directory reads its parent and holds its own keys', () => {
    const parent = new Directory();
    const ana = new Signer('ana', 'person');
    const bo = new Signer('bo', 'person');
    parent.add('ana', ana.key, 'person');
    const child = parent.child();
    child.add('bo', bo.key, 'person');
    expect(child.get('ana')?.key).toBe(ana.key);
    expect(child.hasOwn('ana')).toBe(false);
    expect(child.hasOwn('bo')).toBe(true);
    expect(parent.get('bo')).toBeUndefined();
    expect(() => child.add('ana', new Signer('ana', 'person').key, 'person')).toThrow(
      /another key/,
    );
  });

  it('a signer signs only its own records', () => {
    expect(() => new Signer('bo', 'person').sign(draft('ana'))).toThrow(/cannot sign/);
  });
});

describe('agents draft, people sign (A3, H1)', () => {
  it('an agent key refuses to sign a reserved concept, and may sign the rest', () => {
    const { s, dir } = pair('agent');
    expect(() => s.sign(draft('ana', key(ELECTION), { title: 't' }))).toThrow(
      /agent key never signs/,
    );
    expect(signatureRefusal(dir, s.sign(draft('ana', key(WITNESS_STAMP), { e: 'x' })))).toBeNull();
  });

  keeps('H1', 'a reserved record an agent key signed anyway is refused on arrival', () => {
    const person = new Signer('ana', 'person');
    const dir = new Directory();
    dir.add('ana', person.key, 'agent');
    expect(signatureRefusal(dir, person.sign(draft('ana', key(ELECTION), { title: 't' })))).toBe(
      `an agent key signed ${key(ELECTION)}`,
    );
  });

  it('in a world, an agent party cannot create an election', async () => {
    const w = new World([
      { name: 'bot', role: 'officer', agent: true },
      { name: 'o1', role: 'officer' },
    ]);
    await expect(w.publish('bot', draft('bot', key(ELECTION), { title: 't' }))).rejects.toThrow(
      /agent key never signs/,
    );
  });
});

describe('a forged record in transit is quarantined at every party', () => {
  it('altered by a courier, it never reaches a view', async () => {
    const w = new World([
      { name: 'o1', role: 'officer' },
      { name: 'va', role: 'voter' },
    ]);
    const good = w.sign('va', draft('va'));
    const forged = { ...good, author: 'o1' };
    await w.party('va').courier.send(addressOf('o1'), forged);
    await w.settle();
    expect((await w.log('o1')).records()).toEqual([]);
    const q = await w.party('o1').store.quarantined();
    expect(q.map((x) => x.reason)).toEqual(['id is not the hash of its content']);
  });
});

describe('no secret key leaves its signer (H7, intent I4)', () => {
  keeps(
    'H7',
    'no answer, script line or stored record of a whole election carries a secret key',
    async () => {
      const { readFileSync } = await import('node:fs');
      const { generateSigningKey } = await import('@cosys/crypto');
      const { run } = await import('../../src/script/script');
      const script = JSON.parse(
        readFileSync(new URL('../../scenarios/full-election.json', import.meta.url), 'utf8'),
      ) as import('../../src/script/script').Script;
      const secrets = new Map(script.parties.map((p) => [p.name, generateSigningKey()]));
      const w = new World(script.parties, undefined, (name) => secrets.get(name));
      const out = await run(script, w);
      const seen = [JSON.stringify(out), JSON.stringify(script)];
      for (const p of script.parties) {
        seen.push(JSON.stringify(await w.party(p.name).store.log()));
        seen.push(
          JSON.stringify(w.party(p.name).signer),
          Object.keys(w.party(p.name).signer).join(),
        );
      }
      const text = seen.join('\n');
      for (const secret of secrets.values()) {
        expect(text).not.toContain(bytesToHex(secret));
        expect(text).not.toContain(Buffer.from(secret).toString('base64'));
      }
      expect(out.filter((o) => 'refused' in o)).toHaveLength(3);
    },
  );
});
