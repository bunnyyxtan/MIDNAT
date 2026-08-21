/**
 * Route truth: does the router actually SERVE the page it claims to, and does
 * an invented address actually 404?
 *
 * The certification blocker this closes: vercel.json rewrites every path to
 * /index.html, so an HTTP-only sweep sees `200 OK` + identical HTML for a real
 * route (/docs) and an invented one (/completely-invented-random-page). Status
 * alone therefore reports invented routes as PASS. Status is not a verdict.
 *
 * This harness drives a real browser, lets the SPA render, and reads the
 * RENDERED IDENTITY of each path (document.title, the first <h1>, and whether
 * the NotFound component is on screen). It then asserts three things the old
 * sweep could not:
 *   - every real route renders its OWN identity and is NOT the 404 page,
 *   - every invented path renders the NotFound component,
 *   - a real route and an invented one render DIFFERENT identities.
 *
 * Same conventions as consent-qa.mjs: playwright-core, chromium from
 * CHROME_PATH, need()-style hard assertions, non-zero exit on failure, and
 * evidence written to disk. After a headless run, kill leftover browsers:
 *   pkill -f "[c]hrome-headless" || true
 */
import { chromium } from 'playwright-core';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const BASE = (process.argv[2] ?? process.env.AUDIT_BASE ?? 'https://midnat.xyz').replace(/\/$/, '');
const OUT = 'evidence/route-truth';
mkdirSync(OUT, { recursive: true });

/**
 * The route list is read from the site map's own source, reconstructed the way
 * ALL_PUBLIC_ROUTES is built there: the protocol shelf hrefs, one /docs/<slug>
 * per DOCS entry, /about, /brand, the trust shelf hrefs, /legal, and one
 * /legal/<slug> per LEGAL entry, with '/' at the front. A hand-typed list here
 * would quietly stop covering a page added later, which is the same silent-pass
 * failure this whole harness exists to kill.
 */
const SITE_MAP = readFileSync(
  new URL('../../apps/web/src/lib/site-map.ts', import.meta.url),
  'utf8',
);

/** The literal hrefs from a `readonly SiteLink[]` block, e.g. PROTOCOL_PAGES. */
function hrefsFromArray(name) {
  const start = SITE_MAP.indexOf(`export const ${name}`);
  if (start < 0) return [];
  const end = SITE_MAP.indexOf('];', start);
  if (end < 0) return [];
  const block = SITE_MAP.slice(start, end);
  return [...block.matchAll(/href:\s*'(\/[^']*)'/g)].map((m) => m[1]);
}

/** The `slug: '...'` values from a `readonly XMeta[]` block, e.g. DOCS/LEGAL. */
function slugsFromArray(name) {
  const start = SITE_MAP.indexOf(`export const ${name}`);
  if (start < 0) return [];
  const end = SITE_MAP.indexOf('];', start);
  if (end < 0) return [];
  const block = SITE_MAP.slice(start, end);
  return [...block.matchAll(/slug:\s*'([^']*)'/g)].map((m) => m[1]);
}

const protocolHrefs = hrefsFromArray('PROTOCOL_PAGES');
const trustHrefs = hrefsFromArray('TRUST_PAGES');
const docSlugs = slugsFromArray('DOCS');
const legalSlugs = slugsFromArray('LEGAL');

const REAL_ROUTES = [
  '/',
  ...protocolHrefs,
  ...docSlugs.map((s) => (s === '' ? '/docs' : `/docs/${s}`)),
  '/about',
  '/brand',
  ...trustHrefs,
  '/legal',
  ...legalSlugs.map((s) => `/legal/${s}`),
].filter((href, i, all) => all.indexOf(href) === i);

/**
 * A harness that silently checks nothing is the exact bug we are fixing. If the
 * parse yields no routes, the site map changed shape and this is broken; exit
 * non-zero rather than pass on an empty set.
 */
if (REAL_ROUTES.length === 0) {
  console.error(
    'route parse from site-map.ts yielded ZERO routes; the parser is broken or the file changed shape. Refusing to pass on nothing.',
  );
  process.exit(1);
}

/**
 * Invented paths that no page owns. /completely-invented-random-page is the one
 * the certification sweep reported as PASS; the others cover a fake doc and a
 * fake legal page so a route-shaped guess cannot slip through either.
 */
const INVENTED_PATHS = [
  '/completely-invented-random-page',
  '/docs/this-doc-does-not-exist',
  '/legal/not-a-real-policy',
  '/protocol-but-wrong',
];

/**
 * The 404 markers, copied from not-found.tsx. If the harness stops finding
 * them, the regression test in the site package fails loudly rather than the
 * harness quietly passing everything.
 */
const NOT_FOUND_MARKERS = ['Error 404', 'Nothing is listed at this address'];

const report = { base: BASE, generatedAt: new Date().toISOString(), real: [], invented: [], comparisons: [] };
const note = {
  statusIsNotTheVerdict:
    'HTTP status alone is NOT the verdict. vercel.json rewrites every path to /index.html, so a real route and an invented one both return 200 with identical HTML. The verdict is the RENDERED identity: document.title, the first h1, and whether the NotFound component is on screen. Status is recorded only to prove it cannot distinguish the two.',
};
report.note = note;

const failures = [];
const need = (label, condition, detail) => {
  if (condition) return;
  failures.push(`${label}: ${detail}`);
  console.log(`  FAIL  ${label}: ${detail}`);
};
const say = (label, data) => {
  console.log(`\n--- ${label}\n${JSON.stringify(data, null, 2)}`);
};

/**
 * A browser per case, matching consent-qa.mjs: this box is tight enough that a
 * long lived chromium gets killed mid run and reads as a mystery failure.
 */
async function visit(path, tag) {
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  let status = null;
  try {
    const resp = await page.goto(`${BASE}${path}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    status = resp ? resp.status() : null;
    // The app is a client-rendered SPA; give it time to route and paint.
    await page.waitForSelector('h1', { timeout: 30_000 }).catch(() => {});
    await page.waitForTimeout(1500);
    const identity = await page.evaluate((markers) => {
      // textContent, not innerText: the 404 eyebrow "Error 404" is uppercased
      // by CSS, and innerText reflects that render as "ERROR 404", so it would
      // never match the marker not-found.tsx actually ships. textContent is the
      // raw DOM text, which is exactly the string the harness greps for.
      const bodyText = document.body ? document.body.textContent : '';
      const h1 = document.querySelector('h1');
      return {
        title: document.title,
        h1: h1 ? h1.textContent.replace(/\s+/g, ' ').trim() : null,
        // NotFound is on screen only when BOTH of its markers are present.
        notFound: markers.every((m) => bodyText.includes(m)),
      };
    }, NOT_FOUND_MARKERS);
    await page.screenshot({ path: `${OUT}/${tag}.png` });
    return { path, status, ...identity };
  } finally {
    await ctx.close();
    await browser.close();
  }
}

const slug = (p) => (p === '/' ? 'root' : p.replace(/^\//, '').replace(/\//g, '-'));

console.log(`route-truth against ${BASE}`);
console.log(`parsed ${REAL_ROUTES.length} real route(s) from site-map.ts, ${INVENTED_PATHS.length} invented path(s)`);

// a. + b. + c. Every real route renders its OWN identity and is NOT NotFound.
for (const path of REAL_ROUTES) {
  const r = await visit(path, `real-${slug(path)}`);
  need(`real ${path}`, r.status === 200, `expected HTTP 200, saw ${r.status}`);
  need(`real ${path}`, !r.notFound, 'rendered the NotFound component on a real route');
  need(`real ${path}`, !!r.title && r.title.length > 0, `has no document.title (${JSON.stringify(r.title)})`);
  need(`real ${path}`, !!r.h1, 'rendered no h1');
  need(
    `real ${path}`,
    r.title !== 'Page not found \u00b7 MIDNAT',
    `title is the 404 title: ${JSON.stringify(r.title)}`,
  );
  report.real.push(r);
  say(`real ${path}`, r);
}

// d. Every invented path renders the NotFound component.
for (const path of INVENTED_PATHS) {
  const r = await visit(path, `invented-${slug(path)}`);
  need(`invented ${path}`, r.notFound, `did NOT render NotFound (title=${JSON.stringify(r.title)}, h1=${JSON.stringify(r.h1)})`);
  need(
    `invented ${path}`,
    r.h1 === 'Nothing is listed at this address',
    `h1 is not the 404 heading: ${JSON.stringify(r.h1)}`,
  );
  report.invented.push(r);
  say(`invented ${path}`, r);
}

// e. A real route and an invented one render DIFFERENT identities. This is the
//    claim the HTTP-only sweep could not make: same status, same HTML, but the
//    rendered identity is different. Every real route is compared against every
//    invented one so no single lucky pairing carries the check.
const identityKey = (r) => `${r.title} || ${r.h1} || notFound=${r.notFound}`;
for (const real of report.real) {
  for (const invented of report.invented) {
    const differ = identityKey(real) !== identityKey(invented);
    report.comparisons.push({
      real: real.path,
      invented: invented.path,
      realIdentity: identityKey(real),
      inventedIdentity: identityKey(invented),
      sameHttpStatus: real.status === invented.status,
      identitiesDiffer: differ,
    });
    need(
      `differ ${real.path} vs ${invented.path}`,
      differ,
      `real and invented rendered the SAME identity: ${identityKey(real)}`,
    );
  }
}

// State the point plainly in the evidence: status could not tell them apart.
const anySameStatus = report.comparisons.some((c) => c.sameHttpStatus);
report.statusCouldNotDistinguish = anySameStatus;
say('status vs identity', {
  ...note,
  realRoutesChecked: report.real.length,
  inventedPathsChecked: report.invented.length,
  pairsCompared: report.comparisons.length,
  someRealAndInventedShareHttpStatus: anySameStatus,
});

report.summary = {
  realRoutesChecked: report.real.length,
  inventedPathsChecked: report.invented.length,
  pairsCompared: report.comparisons.length,
  passed: failures.length === 0,
  failures,
};
writeFileSync(`${OUT}/report.json`, JSON.stringify(report, null, 2));
console.log(`\nscreenshots and report in ${OUT}/`);

if (failures.length > 0) {
  console.log(`\nFAILED with ${failures.length} problem(s):`);
  for (const line of failures) console.log(`  - ${line}`);
  process.exit(1);
}
console.log(`\nall checks passed: ${report.real.length} real routes, ${report.invented.length} invented paths, ${report.comparisons.length} real-vs-invented comparisons`);
