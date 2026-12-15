/**
 * The refusals the officer verbs raise, in upstream's shapes: a name, a code and a fixed message
 * that never carries an input. `NetworkVerbError` is what `found` and `authority-id` raise and may
 * name the argument at fault; `VerbRefusal` is what the other officer verbs raise;
 * `TokenSignerError` is a use of the officer's key that the token did not open in `found`;
 * `ApprovalRefusal` is a call whose approval token is absent, ambiguous or malformed.
 *
 * @module
 */

import { VerbError, type ErrorView } from '../ctl/protocol';

export class Refusal extends VerbError {
  constructor(
    name: string,
    code: string,
    readonly text: string,
    readonly causes: readonly string[] = [name],
  ) {
    super(name, code);
  }
  override view(): ErrorView {
    // A refusal with no code (upstream's `PairedBrowserRemoveError`) shows none.
    if (this.code === '') return { name: this.name, message: this.text, chain: [...this.causes] };
    return { name: this.name, code: this.code, message: this.text, chain: [...this.causes] };
  }
}

export const networkVerbError = (code: string, arg?: string): Refusal =>
  new Refusal(
    'NetworkVerbError',
    code,
    `officer verb refused (${code}${arg === undefined ? '' : ` ${arg}`})`,
  );

export const verbRefusal = (code: string): Refusal =>
  new Refusal('VerbRefusal', code, `officer verb refused (${code})`);

export const tokenRefused = (operation: 'provision' | 'hold'): Refusal =>
  new Refusal(
    'TokenSignerError',
    'token-refused',
    `token signer refused (token-refused, ${operation})`,
    ['TokenSignerError', 'KeyVaultError'],
  );

/** Upstream's `ApprovalRefusal`: the call's approval token is absent, ambiguous or unusable. */
export const approvalRefusal = (code: string): Refusal =>
  new Refusal('ApprovalRefusal', code, `approval refused (${code})`);

/** An engine's own error, which upstream answers with its message and no code. */
export class EngineError extends VerbError {
  constructor(readonly text: string) {
    super('Error', '');
  }
  override view(): ErrorView {
    return { name: 'Error', message: this.text, chain: ['Error'] };
  }
}
