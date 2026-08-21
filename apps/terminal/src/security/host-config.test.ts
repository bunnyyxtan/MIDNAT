import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

// @ts-expect-error plain script, no types
import { hostConfig, HOST_CONFIG_PATH } from '../../scripts/gen-host-config.mjs';

/**
 * The host configuration is generated, not hand written. A hand edit to
 * vercel.json would silently take the deployed headers away from
 * security/headers.json, which is the file the build reads when it mirrors the
 * policy into the HTML. Then the header and the meta tag would disagree and
 * only a request to the live host would show it.
 */
describe('static host configuration', () => {
  it('matches security/headers.json', () => {
    const onDisk = JSON.parse(readFileSync(HOST_CONFIG_PATH, 'utf8'));
    expect(onDisk).toEqual(hostConfig());
  });

  it('sends a content policy and falls every route back to the bundle', () => {
    const config = hostConfig();
    const headers = config.headers[0].headers.map(
      (h: { key: string }) => h.key,
    );
    expect(headers).toContain('Content-Security-Policy');
    expect(config.rewrites).toEqual([
      { source: '/(.*)', destination: '/index.html' },
    ]);
  });
});
