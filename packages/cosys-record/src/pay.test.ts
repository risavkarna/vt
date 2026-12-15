import { describe, expect, it } from 'vitest';

import { isKind, modalityOf, relayOf, travelsUnderGrant } from './kinds';
import {
  PAY_KINDS,
  PAY_ROW_CONTEXT,
  isPayKind,
  openMessage,
  payRequestBodySchema,
  payRequestSchema,
  payStatusSchema,
  cosignMessage,
  requestMessage,
  statusMessage,
} from './pay';
import { BRIDGE_ROW_CONTEXT } from './bridge';

import './pay-kinds';

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const body = {
  requestId: '01JC0000000000000000000000',
  deviceId: 'mother-phone',
  actor: 'a'.repeat(64),
  modality: 'health',
  mode: 'cosys',
  payerKey: 'c'.repeat(64),
  payee: { org: 'b'.repeat(64), account: { kind: 'vpa', value: 'clinic-desk' } },
  payerIn: 'nepal',
  amount: { minor: 150000, currency: 'NPR' },
  purpose: 'health_service',
  reference: 'INV-2026-0042',
  createdAt: '2026-11-05T05:00:00.000Z',
  expiresAt: '2026-11-11T10:00:00.000Z',
} as const;

describe('the pay: class in the kind registry', () => {
  it('registers three kinds under its own modality, none carried by a grant, each to the request parties', () => {
    for (const kind of PAY_KINDS) {
      expect(isKind(kind)).toBe(true);
      expect(isPayKind(kind)).toBe(true);
      expect(modalityOf(kind)).toBe('pay');
      expect(travelsUnderGrant(kind)).toBe(false);
      expect(relayOf(kind)).toBe('request_parties');
    }
    expect(isPayKind('bridge:ack')).toBe(false);
  });
});

describe('the bytes a pay row signature covers', () => {
  it('open with the pay domain, which is no other class’s', () => {
    const message = text(requestMessage(body));
    expect(message.startsWith(`${PAY_ROW_CONTEXT}\n`)).toBe(true);
    expect(PAY_ROW_CONTEXT).toBe('cosys-pay/row/v1');
    expect(PAY_ROW_CONTEXT).not.toBe(BRIDGE_ROW_CONTEXT);
  });

  it('bind each kind to its own row, so one kind’s signature never covers another’s', () => {
    const open = {
      id: body.requestId,
      requestId: body.requestId,
      rail: 'rail-a',
      deviceId: body.deviceId,
      at: body.createdAt,
    };
    const status = {
      id: body.requestId,
      requestId: body.requestId,
      bridge: 'd'.repeat(64),
      deviceId: body.deviceId,
      status: 'sent' as const,
      at: body.createdAt,
    };
    const messages = [requestMessage(body), openMessage(open), statusMessage(status)].map(text);
    expect(new Set(messages).size).toBe(3);
    expect(messages[0]).toContain('"pay:request"');
    expect(messages[1]).toContain('"pay:open"');
    expect(messages[2]).toContain('"pay:status"');
  });
});

describe('the request, as both parties sign it', () => {
  it('needs both signatures, and holds no free text', () => {
    expect(payRequestBodySchema.safeParse(body).success).toBe(true);
    expect(payRequestSchema.safeParse(body).success).toBe(false);
    expect(payRequestBodySchema.safeParse({ ...body, reference: 'HbA1c test' }).success).toBe(
      false,
    );
    expect(payRequestBodySchema.safeParse({ ...body, note: 'anything' }).success).toBe(false);
  });

  it('carries a failure reason in a status only as a code', () => {
    const status = {
      id: body.requestId,
      requestId: body.requestId,
      bridge: 'd'.repeat(64),
      deviceId: 'estate',
      status: 'failed',
      reason: 'The rail failed your payment',
      at: body.createdAt,
      signature: `${'A'.repeat(86)}==`,
    };
    expect(payStatusSchema.safeParse(status).success).toBe(false);
    expect(payStatusSchema.safeParse({ ...status, reason: 'rail_refused' }).success).toBe(true);
  });
});

describe('the vector SOMA’s kernel rebuilds (pay-row-vectors-v1.json)', () => {
  it('holds the bytes this module signs today', async () => {
    const vector = (await import('./pay-row-vectors-v1.json')).default;
    expect(text(requestMessage(payRequestSchema.parse(vector.request)))).toBe(
      vector.requestMessage,
    );
    expect(text(openMessage(vector.open))).toBe(vector.openMessage);
    const { cosigner } = payRequestSchema.parse(vector.request).signatures;
    expect(text(cosignMessage(payRequestSchema.parse(vector.request), cosigner))).toBe(vector.cosignMessage);
  });
});
