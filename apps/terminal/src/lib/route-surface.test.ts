import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const marketsSource = readFileSync(
  fileURLToPath(new URL('../pages/markets.tsx', import.meta.url)),
  'utf8',
);

describe('public terminal destinations keep their own screen identity', () => {
  it('renders the Markets directory instead of redirecting desktop visitors to Trade', () => {
    expect(marketsSource).toContain('data-testid="view-markets"');
    expect(marketsSource).not.toMatch(/<Redirect\b[^>]*to="\/trade"/);
  });
});