import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { APP_URL, LANDING_URL } from './config';

/**
 * One host, one deployment.
 *
 * The terminal used to share a deployment with the public site: the router put
 * the site at "/" and the terminal at "/app/", and a raw redirect in each
 * index.html steered whichever host had landed on the wrong one. The site has
 * since moved to its own deployment, so the terminal owns this root outright.
 *
 * The redirects are what these tests now guard against. A leftover host check
 * here would fire on app.midnat.xyz and bounce the terminal off its own host
 * with nothing left to bounce it back -- a redirect loop or a dead app, from
 * code that reads as harmless legacy.
 */
describe('the terminal owns its host outright', () => {
  const indexHtml = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'index.html'),
    'utf8',
  );

  it('redirects no host anywhere', () => {
    expect(indexHtml).not.toContain('window.location.replace');
    expect(indexHtml).not.toMatch(/window\.location\.hostname\s*===/);
  });

  it('serves the terminal from the root, not from a mount', () => {
    // The "/app/" mount belonged to the shared deployment. An absolute URL
    // still carrying it points at a path this deployment no longer serves.
    expect(indexHtml).not.toContain('/app/');
  });

  it('runs nothing before the bundle', () => {
    const scripts = indexHtml.match(/<script/g) ?? [];
    expect(scripts.length, 'the only script is the module bundle').toBe(1);
    expect(indexHtml).toContain('<script type="module"');
  });
});

describe('the terminal names one canonical origin', () => {
  const indexHtml = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'index.html'),
    'utf8',
  );

  // The same terminal answers on the generated deployment URL and on the custom
  // domain. Without a canonical those index as separate sites.
  const canonical = `${APP_URL}/`;

  it('points canonical and og:url at its own origin', () => {
    expect(indexHtml).toContain(`<link rel="canonical" href="${canonical}" />`);
    expect(indexHtml).toContain(`<meta property="og:url" content="${canonical}" />`);
  });

  it('does not hand its canonical to the public site', () => {
    expect(canonical.startsWith(LANDING_URL)).toBe(false);
    expect(new URL(APP_URL).host).not.toBe(new URL(LANDING_URL).host);
  });
});
