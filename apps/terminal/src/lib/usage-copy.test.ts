import { describe, expect, it } from 'vitest';
import type { IntelligenceUsage } from '@midnat/api-client-react';
import { usageNoteCopy, usageRefusalCopy } from './usage-copy';

/**
 * The copy laws are the product here, so they are tested as rules rather than
 * as strings: nothing is said when nothing is happening, nothing counts
 * questions out loud, and nothing blames the person asking.
 */

const BLAME = [
  /rate limit/i,
  /exceeded/i,
  /too many/i,
  /abuse/i,
  /you have used/i,
  /quota/i,
  /upgrade/i,
  /throttl/i,
];

function assertNeutral(text: string) {
  for (const pattern of BLAME) expect(text).not.toMatch(pattern);
  // No em or en dashes in user-visible copy.
  expect(text).not.toMatch(/[\u2013\u2014]/);
  // No meter: a bare number would turn curiosity into budgeting.
  expect(text).not.toMatch(/\d/);
}

describe('usage note', () => {
  it('says nothing when nothing is limited', () => {
    expect(usageNoteCopy(undefined)).toBeNull();
    expect(usageNoteCopy({ modelLimited: false, nearLimit: false })).toBeNull();
  });

  it('warns quietly once the allowance is nearly spent', () => {
    const copy = usageNoteCopy({ modelLimited: false, nearLimit: true });
    expect(copy?.tone).toBe('near');
    expect(copy?.text).toMatch(/refills automatically/i);
    assertNeutral(copy!.text);
  });

  it('names what still works when interpretation is limited', () => {
    const copy = usageNoteCopy({ modelLimited: true, nearLimit: true, reason: 'USER_BUDGET' });
    expect(copy?.tone).toBe('limited');
    expect(copy?.text).toMatch(/refilling automatically/i);
    expect(copy?.text).toMatch(/scenarios and verification remain available/i);
    assertNeutral(copy!.text);
  });

  it('does not blame the trader for a service or provider limit', () => {
    for (const reason of ['SERVICE_BUDGET', 'PROVIDER_CAPACITY'] as const) {
      const copy = usageNoteCopy({ modelLimited: true, nearLimit: false, reason });
      expect(copy?.text).toMatch(/across MIDNAT/i);
      // Their own allowance is untouched, so it is never mentioned.
      expect(copy?.text).not.toMatch(/your intelligence allowance/i);
      assertNeutral(copy!.text);
    }
  });

  it('explains a burst as pace, not as a penalty', () => {
    const copy = usageNoteCopy({ modelLimited: true, nearLimit: false, reason: 'BURST' });
    expect(copy?.text).toMatch(/deterministic/i);
    assertNeutral(copy!.text);
  });

  it('puts a shared connection on the connection, not on the trader', () => {
    // An office, a campus and a carrier NAT all arrive as one address. The
    // person reading this may have asked one question all day, so the
    // sentence must not point at them or at their allowance.
    const copy = usageNoteCopy({ modelLimited: true, nearLimit: false, reason: 'NETWORK_LIMIT' });
    expect(copy?.text).toMatch(/this connection/i);
    expect(copy?.text).not.toMatch(/your/i);
    assertNeutral(copy!.text);
  });

  it('keeps every variant neutral', () => {
    const reasons: IntelligenceUsage['reason'][] = [
      'USER_BUDGET',
      'SERVICE_BUDGET',
      'PROVIDER_CAPACITY',
      'BURST',
      'NETWORK_LIMIT',
      'NETWORK_ABUSE',
      'CONCURRENCY',
      undefined,
    ];
    for (const reason of reasons) {
      const copy = usageNoteCopy({ modelLimited: true, nearLimit: true, ...(reason ? { reason } : {}) });
      expect(copy).not.toBeNull();
      assertNeutral(copy!.text);
    }
  });
});

describe('refusal copy', () => {
  it('explains a second question while the first is still being written', () => {
    const text = usageRefusalCopy('CONCURRENCY', 'ignored');
    expect(text).toMatch(/still writing your previous answer/i);
    assertNeutral(text);
  });

  it('describes a network limit without accusing the person', () => {
    const text = usageRefusalCopy('NETWORK_ABUSE', 'ignored');
    expect(text).toMatch(/temporarily limited on this connection/i);
    expect(text).toMatch(/remain available/i);
    assertNeutral(text);
  });

  it('falls back to the server sentence for anything else', () => {
    expect(usageRefusalCopy(undefined, 'The engine did not respond.')).toBe(
      'The engine did not respond.',
    );
  });
});
