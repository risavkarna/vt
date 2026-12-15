import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  BRIDGE_KINDS,
  BRIDGE_ROW_CONTEXT,
  bridgeBodySchemas,
  bridgePayloadSchemas,
  bridgeRowMessage,
  FOREIGN_TEXT_MAX,
  importShape,
  importStandsFor,
  originOfRow,
  registerImportShapes,
} from './bridge';
import { isAuthoredByAnother, isControlKind, isKind, modalityOf, travelsUnderGrant } from './kinds';
import { entryRef } from './refs';
import { originOf, parseOrigin } from './protocols';

/** The rows a bridge writes (ADR-22 §2, §3; PLAN M19-2): the shapes, not the keys. */

const KEY = 'a'.repeat(64);
const SIG = 'b'.repeat(128);
const ROW = '01J0000000000000000000000A';
const origin = (to: string) => ({ role: 'origin', to, kind: 'origin' as const });

const testReading = z.strictObject({ value: z.number(), unit: z.string() });
registerImportShapes('test-health', { test_reading: testReading });

const importBody = {
  refs: [origin('fhir:Observation/obs-1')],
  as: 'test_reading',
  body: { value: 5.6, unit: '%' },
  foreign: { mediaType: 'application/fhir+json', text: '{"resourceType":"Observation"}' },
};

describe('origins', () => {
  it('name a listed protocol and a foreign id, and nothing else', () => {
    expect(originOf('fhir', 'Observation/1')).toBe('fhir:Observation/1');
    expect(originOf('gopher', 'x')).toBeNull();
    expect(originOf('csv', '')).toBeNull();
    expect(parseOrigin('csv:lab-a/2026-10-01/row-7')).toEqual({
      protocol: 'csv',
      id: 'lab-a/2026-10-01/row-7',
    });
    expect(parseOrigin('Observation/1')).toBeNull();
  });
});

describe('the bridge kinds', () => {
  it('are not kinds until a process imports their registration', async () => {
    expect(isKind('bridge:import')).toBe(false);
    await import('./bridge-kinds');
    for (const kind of BRIDGE_KINDS) {
      expect(isKind(kind)).toBe(true);
      expect(modalityOf(kind)).toBe('bridge');
      expect(travelsUnderGrant(kind)).toBe(false);
      expect(isAuthoredByAnother(kind)).toBe(true);
    }
    expect(isControlKind('bridge:import')).toBe(false);
    expect(isControlKind('bridge:receipt')).toBe(true);
  });
});

describe('an import', () => {
  it('names one origin, a registered shape, a body of that shape and the foreign object', () => {
    expect(bridgeBodySchemas['bridge:import'].safeParse(importBody).success).toBe(true);
    const noOrigin = { ...importBody, refs: [] };
    const twoOrigins = { ...importBody, refs: [origin('fhir:a'), origin('fhir:b')] };
    const unknownShape = { ...importBody, as: 'cgm_series' };
    const wrongBody = { ...importBody, body: { value: '5.6', unit: '%' } };
    for (const body of [noOrigin, twoOrigins, unknownShape, wrongBody]) {
      expect(bridgeBodySchemas['bridge:import'].safeParse(body).success).toBe(false);
    }
  });

  it('keeps a large foreign object by its digest, never truncated', () => {
    const large = {
      ...importBody,
      foreign: { mediaType: 'text/csv', text: 'x'.repeat(FOREIGN_TEXT_MAX + 1) },
    };
    expect(bridgeBodySchemas['bridge:import'].safeParse(large).success).toBe(false);
    const byDigest = {
      ...importBody,
      foreign: { mediaType: 'text/csv', sha256: 'c'.repeat(64), bytes: 20_000 },
    };
    expect(bridgeBodySchemas['bridge:import'].safeParse(byDigest).success).toBe(true);
  });

  it('lets a modality own its shape names', () => {
    expect(importShape('test_reading')).toBeDefined();
    expect(() => registerImportShapes('test-other', { test_reading: z.string() })).toThrow(
      /test-health/,
    );
    expect(() => registerImportShapes('test-health', { test_reading: testReading })).not.toThrow();
  });

  // ADR-20 §9 as amended 2026-11-03: what a forwarded import stands for, for a patient's scope.
  it('records the kind a shape stands for, and only for a shape registered with it', () => {
    expect(importStandsFor('test_reading')).toBeUndefined();
    registerImportShapes(
      'test-health',
      { test_reading: testReading },
      { test_reading: 'test_result' },
    );
    expect(importStandsFor('test_reading')).toBe('test_result');
    expect(() =>
      registerImportShapes('test-health', { test_reading: testReading }, { test_other: 'x' }),
    ).toThrow(/test_other/);
    expect(importStandsFor('test_other')).toBeUndefined();
    registerImportShapes('test-health', { test_reading: testReading });
    expect(importStandsFor('test_reading')).toBeUndefined();
  });
});

describe('the other bodies', () => {
  it('an acknowledgement is about one row and names what it became', () => {
    const ack = bridgeBodySchemas['bridge:ack'];
    expect(
      ack.safeParse({ refs: [origin('nostr:event-1'), entryRef('subject', ROW)] }).success,
    ).toBe(true);
    expect(ack.safeParse({ refs: [origin('nostr:event-1')] }).success).toBe(false);
  });

  it('a receipt answers one request and says what the foreign side keeps', () => {
    const receipt = bridgeBodySchemas['bridge:receipt'];
    const body = {
      refs: [entryRef('request', ROW)],
      requestHash: 'c'.repeat(64),
      backups: { retentionDays: 30 },
      purgedAt: '2026-10-22T10:00:00+05:45',
      purged: [ROW],
      foreignKeeps: 'Nothing: this bridge imports only.',
    };
    expect(receipt.safeParse(body).success).toBe(true);
    expect(receipt.safeParse({ ...body, refs: [] }).success).toBe(false);
    expect(receipt.safeParse({ ...body, foreignKeeps: ' ' }).success).toBe(false);
  });
});

describe('the envelope', () => {
  const payload = {
    bridge: KEY,
    patient: 'd'.repeat(64),
    actor: { instance: 'estate-1', key: 'e'.repeat(64), signature: SIG },
    body: importBody,
    signature: SIG,
  };

  it('carries the bridge, the patient, the instance and the body, and nothing else', () => {
    expect(bridgePayloadSchemas['bridge:import'].safeParse(payload).success).toBe(true);
    expect(bridgePayloadSchemas['bridge:import'].safeParse({ ...payload, score: 1 }).success).toBe(
      false,
    );
    expect(originOfRow(bridgePayloadSchemas['bridge:import'].parse(payload))).toBe(
      'fhir:Observation/obs-1',
    );
  });

  it('signs bytes no clinic row and no instance signature can stand in for', () => {
    const header = {
      id: ROW,
      kind: 'bridge:import',
      deviceId: 'bridge-1',
      occurredAt: '2026-10-22T10:00:00+05:45',
    };
    const text = new TextDecoder().decode(bridgeRowMessage(header, payload));
    expect(text.startsWith(`${BRIDGE_ROW_CONTEXT}\n`)).toBe(true);
    expect(text).not.toContain(SIG);
    const other = bridgeRowMessage(header, {
      ...payload,
      actor: { ...payload.actor, signature: 'f'.repeat(128) },
    });
    expect(new TextDecoder().decode(other)).toBe(text);
  });
});
