import { describe, expect, it } from 'vitest';

import { decodePayText, encodePayText } from './pay-text';

describe('the texts the payment flow passes by hand', () => {
  it('reads back what it wrote, whitespace from a message app and all', () => {
    const quote = {
      payee: 'b'.repeat(64),
      reference: 'Q-1',
      amount: { minor: 250000, currency: 'NPR' },
      note: 'नमस्ते',
    };
    const text = encodePayText('quote', quote);
    expect(decodePayText('quote', `  ${text.slice(0, 20)}\n${text.slice(20)} `)).toEqual(quote);
  });

  it('never reads one kind as another, or a pairing code, or a broken paste', () => {
    const text = encodePayText('ask', { requestId: 'x' });
    expect(decodePayText('signed', text)).toBeNull();
    expect(decodePayText('ask', 'tapp://pair/1/AAAA')).toBeNull();
    expect(decodePayText('ask', text.slice(0, -5))).toBeNull();
  });
});
