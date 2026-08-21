import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'path';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

/**
 * The terminal is a static bundle. Two things about the way it is served have
 * to be decided at build time rather than by the host:
 *
 *   BASE_PATH  the path the bundle is mounted on. Assets are emitted for it, so
 *              a wrong value 404s every one of them. Defaults to the domain
 *              root, which is how app.midnat.xyz serves it.
 *   headers    the production response headers, in security/headers.json. The
 *              Content-Security-Policy from that file is mirrored into a
 *              build-only <meta http-equiv> so the policy survives a host that
 *              drops the header. See security/README.md.
 */
const basePath = process.env.BASE_PATH ?? '/';

const rawPort = process.env.PORT;
const port = rawPort === undefined ? 5173 : Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

function productionCsp(): string {
  const file = path.resolve(import.meta.dirname, 'security', 'headers.json');
  const headers = JSON.parse(readFileSync(file, 'utf8')) as Record<
    string,
    string
  >;
  const policy = headers['Content-Security-Policy'];
  if (!policy) {
    throw new Error(
      'No Content-Security-Policy in security/headers.json. Refusing to build ' +
        'a production bundle with no content policy.',
    );
  }
  return policy;
}

export default defineConfig(({ command }) => {
  return {
    base: basePath,
    plugins: [
      react(),
      tailwindcss(),
      {
        // Build only. In dev, Vite injects its own inline HMR preamble, which a
        // strict script-src would block: the policy belongs to the shipped
        // bundle, not to the development server.
        name: 'midnat-csp-meta',
        apply: 'build' as const,
        transformIndexHtml(html: string) {
          /*
            Stamp the built HTML with the commit it came from, for the same
            reason the API carries one: an audit has to be able to tell the
            deployed build apart from the pushed source, and being told is not
            evidence. Two surfaces carrying the same stamp also catch the
            split-release case, where the terminal and the API are published
            from different commits.

            'unknown' when git is not available wherever this builds. An honest
            gap beats a fabricated hash.
          */
          const release = ((): { commit: string; commitAt: string } => {
            const read = (args: string[]): string =>
              execFileSync('git', args, {
                encoding: 'utf8',
                stdio: ['ignore', 'pipe', 'ignore'],
              }).trim();
            try {
              return {
                commit: read(['rev-parse', 'HEAD']),
                commitAt: read(['log', '-1', '--format=%cI']),
              };
            } catch {
              return { commit: 'unknown', commitAt: 'unknown' };
            }
          })();
          // frame-ancestors is ignored in a meta tag and the browser logs a
          // console warning for it, which would be noise in exactly the console
          // audits this policy exists to pass. Clickjacking is covered by the
          // X-Frame-Options and frame-ancestors headers.
          const metaPolicy = productionCsp()
            .split(';')
            .map((directive) => directive.trim())
            .filter(
              (directive) => directive && !/^frame-ancestors\b/i.test(directive),
            )
            .join('; ');
          return {
            html,
            tags: [
              {
                tag: 'meta',
                attrs: {
                  'http-equiv': 'Content-Security-Policy',
                  content: metaPolicy,
                },
                injectTo: 'head-prepend' as const,
              },
              {
                tag: 'meta',
                attrs: { name: 'midnat-commit', content: release.commit },
                injectTo: 'head' as const,
              },
              {
                tag: 'meta',
                attrs: { name: 'midnat-commit-at', content: release.commitAt },
                injectTo: 'head' as const,
              },
              {
                tag: 'meta',
                attrs: {
                  name: 'midnat-built-at',
                  content: new Date().toISOString(),
                },
                injectTo: 'head' as const,
              },
            ],
          };
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(import.meta.dirname, 'src'),
      },
      dedupe: ['react', 'react-dom'],
    },
    root: path.resolve(import.meta.dirname),
    build: {
      outDir: path.resolve(import.meta.dirname, 'dist/public'),
      emptyOutDir: true,
    },
    server: {
      port,
      strictPort: true,
      host: '0.0.0.0',
      fs: {
        strict: true,
      },
    },
    preview: {
      port,
      host: '0.0.0.0',
    },
  };
});
