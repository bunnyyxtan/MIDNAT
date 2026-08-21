import type { IntelligenceUsage } from '@midnat/api-client-react';

/**
 * How a fair-use limit is said out loud.
 *
 * Three laws from the usage directive, all of them about tone:
 * - There is no permanent usage meter. A trader should never be counting
 *   questions, so nothing appears until it actually matters.
 * - The words are neutral. A limit is a condition of the service, not a
 *   verdict on the person, so no "rate limit exceeded" and no blame.
 * - The sentence always says what still works, because it is a great deal:
 *   prices, positions, scenarios, verification and every deterministic
 *   answer are untouched by any of this.
 */

export interface UsageNoteCopy {
  tone: 'limited' | 'near';
  text: string;
}

const STILL_AVAILABLE = 'Live market state, scenarios and verification remain available.';

export function usageNoteCopy(usage: IntelligenceUsage | undefined): UsageNoteCopy | null {
  if (!usage) return null;

  if (usage.modelLimited) {
    switch (usage.reason) {
      case 'SERVICE_BUDGET':
      case 'PROVIDER_CAPACITY':
        return {
          tone: 'limited',
          text: `Model interpretation is paused across MIDNAT for a short while. ${STILL_AVAILABLE}`,
        };
      case 'BURST':
        return {
          tone: 'limited',
          text: `Questions are arriving faster than MIDNAT interprets them. This answer is the deterministic one. ${STILL_AVAILABLE}`,
        };
      case 'NETWORK_LIMIT':
        // The condition belongs to the connection, not the person on it, and
        // the sentence has to say so: on shared office, campus and carrier
        // networks the trader reading this has asked almost nothing.
        return {
          tone: 'limited',
          text: `Model interpretation is busy on this connection right now. ${STILL_AVAILABLE}`,
        };
      default:
        return {
          tone: 'limited',
          text: `Model interpretation is temporarily limited. Your Intelligence allowance is refilling automatically. ${STILL_AVAILABLE}`,
        };
    }
  }

  if (usage.nearLimit) {
    return {
      tone: 'near',
      text: 'Most of today\u2019s interpretation allowance is used. It refills automatically through the day.',
    };
  }

  return null;
}

/**
 * Copy for a request the server refused outright, which only happens for
 * network-level abuse protection and for asking again while an answer is
 * still being written.
 */
export function usageRefusalCopy(reason: string | undefined, serverMessage: string): string {
  if (reason === 'CONCURRENCY') return 'MIDNAT is still writing your previous answer. Try again in a moment.';
  if (reason === 'NETWORK_ABUSE' || reason === 'NETWORK_LIMIT') {
    return `Model interpretation is temporarily limited on this connection. ${STILL_AVAILABLE}`;
  }
  return serverMessage;
}
