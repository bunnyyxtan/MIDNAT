/**
 * Terms and risk acknowledgement (directive sections 22, 24, 28, 32-38, 58, 67).
 *
 * Pure. What this records and, more importantly, what it does not:
 *
 *  - It records that THIS BROWSER acknowledged specific document versions on a
 *    specific network at a specific time. Scope is the browser, deliberately.
 *    A click is not a signature, so binding the record to a wallet address
 *    would imply the wallet accepted something it never signed, and would put
 *    a wallet address into storage that has none today. If cryptographic
 *    acceptance is ever wanted, it belongs in a separate EIP-712 flow.
 *
 *  - It authorizes nothing. The gate it feeds stops an economic action until
 *    the reader has seen the risks; the wallet signature that follows is the
 *    only thing that ever moves value.
 *
 *  - It never defaults to accepted. Storage that cannot be read is REQUIRED,
 *    not ACCEPTED, because a silent yes is the one failure mode this system
 *    exists to prevent.
 */

export const ACK_STORAGE_KEY = 'midnat.ack.v1';

export interface AcknowledgementRecord {
  readonly termsVersion: string;
  readonly riskVersion: string;
  readonly testnetVersion: string;
  /** Chain id hex of the deployment the acknowledgement was made against. */
  readonly network: string;
  /** Epoch milliseconds. */
  readonly acceptedAt: number;
  /** Recorded so the scope decision travels with the evidence. */
  readonly scope: 'browser';
}

export interface AcknowledgementTarget {
  readonly termsVersion: string;
  readonly riskVersion: string;
  readonly testnetVersion: string;
  readonly network: string;
}

export type AcknowledgementStatus = 'ACCEPTED' | 'REQUIRED';

export type AcknowledgementReason =
  | 'never-accepted'
  | 'unreadable'
  | 'invalid-record'
  | 'terms-updated'
  | 'risk-updated'
  | 'testnet-updated'
  | 'network-changed';

export interface AcknowledgementEvaluation {
  readonly status: AcknowledgementStatus;
  readonly reason: AcknowledgementReason | null;
  readonly record: AcknowledgementRecord | null;
}

export function parseAcknowledgement(raw: unknown): AcknowledgementRecord | null {
  if (typeof raw !== 'string' || raw.length === 0) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== 'object') return null;
  const value = parsed as Record<string, unknown>;
  const strings = ['termsVersion', 'riskVersion', 'testnetVersion', 'network'];
  for (const field of strings) {
    if (typeof value[field] !== 'string' || value[field] === '') return null;
  }
  if (
    typeof value.acceptedAt !== 'number' ||
    !Number.isFinite(value.acceptedAt) ||
    value.acceptedAt <= 0
  ) {
    return null;
  }
  if (value.scope !== 'browser') return null;
  return {
    termsVersion: value.termsVersion as string,
    riskVersion: value.riskVersion as string,
    testnetVersion: value.testnetVersion as string,
    network: value.network as string,
    acceptedAt: value.acceptedAt,
    scope: 'browser',
  };
}

export function newAcknowledgement(
  target: AcknowledgementTarget,
  now: number,
): AcknowledgementRecord {
  return {
    termsVersion: target.termsVersion,
    riskVersion: target.riskVersion,
    testnetVersion: target.testnetVersion,
    network: target.network,
    acceptedAt: now,
    scope: 'browser',
  };
}

export function serializeAcknowledgement(record: AcknowledgementRecord): string {
  return JSON.stringify(record);
}

export interface EvaluateAcknowledgementInput {
  readonly record: AcknowledgementRecord | null;
  readonly target: AcknowledgementTarget;
  /** True when storage could not be read, which is not the same as empty. */
  readonly unreadable?: boolean;
}

/**
 * Exactly one document version or the network moving is enough to ask again,
 * and nothing else is. Copy edits do not move versions, so they do not ask.
 */
export function evaluateAcknowledgement(
  input: EvaluateAcknowledgementInput,
): AcknowledgementEvaluation {
  const { record, target } = input;
  if (record === null) {
    return {
      status: 'REQUIRED',
      reason: input.unreadable === true ? 'unreadable' : 'never-accepted',
      record: null,
    };
  }
  if (record.network !== target.network) {
    return { status: 'REQUIRED', reason: 'network-changed', record };
  }
  if (record.termsVersion !== target.termsVersion) {
    return { status: 'REQUIRED', reason: 'terms-updated', record };
  }
  if (record.riskVersion !== target.riskVersion) {
    return { status: 'REQUIRED', reason: 'risk-updated', record };
  }
  if (record.testnetVersion !== target.testnetVersion) {
    return { status: 'REQUIRED', reason: 'testnet-updated', record };
  }
  return { status: 'ACCEPTED', reason: null, record };
}

export type WriteGate = 'ALLOW' | 'REQUIRE_ACKNOWLEDGEMENT';

/**
 * The decision the write path asks for. It takes the acknowledgement status
 * and nothing else: privacy choices, analytics, preferences and every other
 * consent value are deliberately absent, so rejecting optional storage can
 * never affect whether a person may trade.
 */
export function writeGate(status: AcknowledgementStatus): WriteGate {
  return status === 'ACCEPTED' ? 'ALLOW' : 'REQUIRE_ACKNOWLEDGEMENT';
}

/** The four acknowledgements the first-use screen asks for. */
export const ACKNOWLEDGEMENT_POINTS: readonly {
  readonly id: string;
  readonly text: string;
}[] = [
  {
    id: 'synthetic',
    text: 'I understand MIDNAT provides synthetic perpetual exposure and does not give me ownership of the underlying equity.',
  },
  {
    id: 'leverage',
    text: 'I understand leveraged positions can lose value and may be liquidated according to protocol rules.',
  },
  {
    id: 'authorization',
    text: 'I understand I am responsible for reviewing transaction parameters and risks before signing with my wallet.',
  },
  {
    id: 'documents',
    text: 'I have read and agree to the Terms and acknowledge the Risk and Testnet disclosures.',
  },
];
