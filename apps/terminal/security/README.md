# Terminal response headers

`headers.json` is the single source of truth for the response headers the
terminal is served with in production. Three consumers read it, so the policy
cannot drift between them:

1. `vite.config.ts` mirrors the Content-Security-Policy into a build-only
   `<meta http-equiv>` tag. The terminal is a static bundle, so no middleware of
   ours can set a header on the document. If a host ever stops sending the
   headers, the meta copy keeps the policy enforced by the browser itself.
2. `vercel.json` is generated from this file by
   `node scripts/gen-host-config.mjs`, and `src/security/host-config.test.ts`
   fails if the two fall out of step.
3. Any other static host should be configured from the same values.

`frame-ancestors` is dropped from the meta copy because a meta tag cannot carry
it and the browser logs a console warning when it tries. Clickjacking is covered
by the `X-Frame-Options` and `frame-ancestors` headers.

Why each CSP origin is present, inventoried from source rather than guessed:

| Origin | Reason |
| --- | --- |
| `api.fontshare.com`, `fonts.googleapis.com` | the two `@import` stylesheets in `src/index.css` |
| `cdn.fontshare.com`, `fonts.gstatic.com` | the font files those stylesheets fetch |
| `testrpc.xlayer.tech` | the browser reads the protocol directly through a viem public client |
| `'self'` | the bundle and the same-origin API |

Two relaxations, both narrow:

- `style-src 'unsafe-inline'`: Radix, vaul and framer-motion set style
  attributes on animated elements. `script-src` stays strict, which is the
  directive that stops injection.
- `chrome-extension:` and `moz-extension:`: browser wallets inject their
  provider into the page. Without these, a strict policy can break wallet
  connect, which for a trading terminal is a total outage.
