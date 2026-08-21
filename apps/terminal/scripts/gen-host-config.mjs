/**
 * Generate the static host configuration from security/headers.json.
 *
 * The terminal is a single-page bundle: every route has to fall back to
 * index.html, and the security headers have to be sent by the host because a
 * static document has no middleware. Both are derived here from one source of
 * truth, and src/security/host-config.test.ts fails if the generated file is
 * out of date.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));

export function hostConfig() {
  const headers = JSON.parse(
    readFileSync(here('../security/headers.json'), 'utf8'),
  );
  return {
    $schema: 'https://openapi.vercel.sh/vercel.json',
    buildCommand: 'pnpm run build',
    outputDirectory: 'dist/public',
    trailingSlash: false,
    rewrites: [{ source: '/(.*)', destination: '/index.html' }],
    headers: [
      {
        source: '/(.*)',
        headers: Object.entries(headers).map(([key, value]) => ({
          key,
          value,
        })),
      },
    ],
  };
}

export const HOST_CONFIG_PATH = here('../vercel.json');

if (import.meta.url === `file://${process.argv[1]}`) {
  writeFileSync(HOST_CONFIG_PATH, `${JSON.stringify(hostConfig(), null, 2)}\n`);
  console.log('wrote vercel.json from security/headers.json');
}
