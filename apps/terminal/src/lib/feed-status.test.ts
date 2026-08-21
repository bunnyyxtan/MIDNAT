import { describe, expect, it } from 'vitest';
import { marketsFallbackText } from './feed-status';

describe('marketsFallbackText', () => {
  it('says loading only while the feed has not failed', () => {
    expect(marketsFallbackText(false)).toBe('Loading markets\u2026');
  });

  it('never claims progress once the feed has failed', () => {
    const failed = marketsFallbackText(true);
    expect(failed).not.toMatch(/loading/i);
    expect(failed).toMatch(/unreachable/i);
  });
});
