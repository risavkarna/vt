/**
 * The compaction manifest module (docs/spec/compaction-manifest.md): canonical hashing, signing
 * by a person key, chain continuity, and the hot-store eligibility check.
 */

import { generateSigningKey } from '@cosys/crypto';
import { expect, test } from 'vitest';

import {
  chainRefusal,
  compactable,
  manifestHash,
  manifestRefusal,
  signBytesOf,
  signManifest,
  type Manifest,
  type UnsignedManifest,
} from '../../src/bridge/compaction-manifest';
import { Directory, Signer } from '../../src/signing';

const base = (over: Partial<UnsignedManifest> = {}): UnsignedManifest => ({
  v: 1,
  strand: 'strand-1',
  schema: 'schema-hash',
  fromHeight: 0,
  toHeight: 2,
  rowCount: 3,
  fileHash: 'file-hash-1',
  hashAlg: 'sha256',
  prev: null,
  signer: 'compactor',
  horizon: 10,
  ...over,
});

test('a signed manifest verifies, and tampering with any field breaks it', () => {
  const secret = generateSigningKey();
  const signer = new Signer('compactor', 'person', secret);
  const dir = new Directory();
  dir.add(signer.name, signer.key, signer.kind);
  const m = signManifest(signBytesOf(secret), base());
  expect(manifestRefusal(dir, m)).toBeNull();
  expect(manifestRefusal(dir, { ...m, fileHash: 'other' })).toBe('bad signature');
  expect(manifestRefusal(dir, { ...m, toHeight: 3, rowCount: 4 })).toBe('bad signature');
  expect(manifestRefusal(dir, { ...m, signer: 'mallory' })).toBe('unknown signer mallory');
  expect(manifestHash(m)).toMatch(/^[0-9a-f]{64}$/);
});

test('an agent key never signs a manifest, however valid the signature', () => {
  const secret = generateSigningKey();
  const agent = new Signer('helper', 'agent', secret);
  const dir = new Directory();
  dir.add(agent.name, agent.key, agent.kind);
  const m = signManifest(signBytesOf(secret), base({ signer: 'helper' }));
  expect(manifestRefusal(dir, m)).toBe('an agent key never signs a manifest');
});

function signedChain(count: number): { dir: Directory; manifests: Manifest[] } {
  const secret = generateSigningKey();
  const signer = new Signer('compactor', 'person', secret);
  const dir = new Directory();
  dir.add(signer.name, signer.key, signer.kind);
  const manifests: Manifest[] = [];
  let prev: string | null = null;
  for (let i = 0; i < count; i++) {
    const m = signManifest(
      signBytesOf(secret),
      base({ fromHeight: i * 3, toHeight: i * 3 + 2, prev, fileHash: `file-hash-${i}` }),
    );
    manifests.push(m);
    prev = manifestHash(m);
  }
  return { dir, manifests };
}

test('a chain continues height by height and hash by hash', () => {
  const { dir, manifests } = signedChain(3);
  expect(chainRefusal(dir, manifests)).toBeNull();
  expect(chainRefusal(dir, [manifests[0]!, manifests[2]!])).toBe('manifest chain is broken');
  const broken = manifests.map((m, i) => (i === 1 ? { ...m, prev: 'nope' } : m));
  // Re-signing is needed to reach the chain check; a forged prev fails at the signature first.
  expect(chainRefusal(dir, broken)).toBe('bad signature');
});

test('shape refusals name the defect', () => {
  const secret = generateSigningKey();
  const signer = new Signer('compactor', 'person', secret);
  const dir = new Directory();
  dir.add(signer.name, signer.key, signer.kind);
  const sign = (m: UnsignedManifest): Manifest => signManifest(signBytesOf(secret), m);
  expect(chainRefusal(dir, [sign(base({ rowCount: 9 }))])).toBe('range and row count disagree');
  expect(chainRefusal(dir, [sign(base({ horizon: 1 }))])).toBe('horizon does not cover the range');
});

test('compactable returns only the manifests past the horizon, and none from a broken chain', () => {
  const { dir, manifests } = signedChain(3);
  expect(compactable(dir, manifests, 5)).toEqual(manifests.slice(0, 2));
  expect(compactable(dir, manifests, 1)).toEqual([]);
  expect(compactable(dir, manifests.slice(1), 99)).toEqual([]);
});
