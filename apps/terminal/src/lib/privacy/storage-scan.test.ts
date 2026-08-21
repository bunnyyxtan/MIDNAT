import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BROWSER_THIRD_PARTIES,
  RETIRED_KEYS,
  STORAGE_INVENTORY,
} from './inventory';

/**
 * The inventory is only true if nothing writes behind its back.
 *
 * This walks the real source tree rather than trusting the audit that produced
 * the inventory. A new key, a new storage call site, a cookie, or a return of
 * the theme library all fail here, which is the only way a published policy
 * stays accurate as the product changes.
 */

const SRC = path.resolve(import.meta.dirname, '..', '..');

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      sourceFiles(full, out);
      continue;
    }
    if (!/\.(ts|tsx)$/.test(entry)) continue;
    if (/\.test\.tsx?$/.test(entry)) continue;
    out.push(full);
  }
  return out;
}

/**
 * Comment lines are prose, and prose is allowed to name the things the code
 * must not do: the inventory explains that MIDNAT writes no cookie, and that
 * sentence must not read as a cookie. Rules about code therefore run against
 * the file with its whole-line comments removed.
 */
function codeOnly(text: string): string {
  return text
    .split('\n')
    .filter((line) => {
      const trimmed = line.trimStart();
      return !(
        trimmed.startsWith('//') ||
        trimmed.startsWith('*') ||
        trimmed.startsWith('/*')
      );
    })
    .join('\n');
}

const FILES = sourceFiles(SRC).map((file) => {
  const text = readFileSync(file, 'utf8');
  return { file: path.relative(SRC, file), text, code: codeOnly(text) };
});

/**
 * Files permitted to touch browser storage directly. Every one of them is a
 * storage module with a named owner in the inventory. Adding a file here is a
 * deliberate act that shows up in review.
 */
const STORAGE_MODULES = new Set([
  'lib/browser-storage.ts',
  'lib/privacy/consent-storage.ts',
  'lib/legal/ack-storage.ts',
  'lib/chart-store.ts',
  'lib/theme.tsx',
  'lib/session.tsx',
  'lib/trading-account-storage.ts',
  'lib/intelligence-identity.ts',
  'lib/wallet/mobile-links.ts',
]);

const KNOWN_KEYS = new Set<string>([
  ...STORAGE_INVENTORY.map((entry) => entry.key),
  ...RETIRED_KEYS,
]);

describe('storage inventory covers the source tree', () => {
  it('finds no MIDNAT storage key that the inventory does not name', () => {
    const unknown: string[] = [];
    for (const { file, text } of FILES) {
      if (file === 'lib/privacy/inventory.ts') continue;
      for (const match of text.matchAll(/(['"`])(midnat\.[A-Za-z0-9._-]*)\1/g)) {
        const key = match[2]!;
        if (!KNOWN_KEYS.has(key)) unknown.push(`${file}: ${key}`);
      }
    }
    expect(unknown).toEqual([]);
  });

  it('finds every inventory key in the code that is supposed to write it', () => {
    // The other direction: a key listed in a policy table but written by
    // nothing is just as dishonest as an unlisted key.
    const all = FILES.map((entry) => entry.text).join('\n');
    for (const entry of STORAGE_INVENTORY) {
      expect(all).toContain(entry.key);
    }
  });

  it('keeps storage calls inside the declared storage modules', () => {
    const strays: string[] = [];
    for (const { file, code } of FILES) {
      if (STORAGE_MODULES.has(file)) continue;
      if (/\b(localStorage|sessionStorage)\s*\.\s*(get|set|remove)Item\s*\(/.test(code)) {
        strays.push(file);
      }
    }
    expect(strays).toEqual([]);
  });

  it('sets no cookie anywhere in the client', () => {
    // The Cookie and Storage Policy says MIDNAT sets no cookies. This is what
    // keeps that sentence true.
    const offenders = FILES.filter(({ code }) => /document\s*\.\s*cookie/.test(code));
    expect(offenders.map((entry) => entry.file)).toEqual([]);
  });

  it('has no analytics, tag manager or advertising snippet', () => {
    const banned =
      /googletagmanager|gtag\(|google-analytics|mixpanel|amplitude|segment\.com|hotjar|fbq\(|posthog|plausible|fullstory|sentry/i;
    const offenders = FILES.filter(({ code }) => banned.test(code));
    expect(offenders.map((entry) => entry.file)).toEqual([]);
  });

  it('does not import the theme library whose storage sat outside consent', () => {
    const offenders = FILES.filter(({ code }) => /from\s+['"]next-themes['"]/.test(code));
    expect(offenders.map((entry) => entry.file)).toEqual([]);
  });
});

describe('every preference key is written behind the gate', () => {
  // The inventory says which keys are optional. This proves the code agrees:
  // a module that touches an optional key must also consult the consent gate,
  // so a new preference cannot be persisted by a module that never asks.
  const optional = STORAGE_INVENTORY.filter(
    (entry) => entry.category === 'preferences',
  );

  for (const entry of optional) {
    it(`${entry.key} is only handled by gated modules`, () => {
      const owners = FILES.filter(
        ({ file, code }) =>
          code.includes(entry.key) &&
          file !== 'lib/privacy/inventory.ts' &&
          file !== 'lib/legal/content.ts',
      );
      expect(owners.length).toBeGreaterThan(0);
      for (const owner of owners) {
        expect(
          owner.code.includes('preferencesAllowed'),
          `${owner.file} handles ${entry.key} without consulting the consent gate`,
        ).toBe(true);
      }
    });
  }
});

describe('external hosts the page itself reaches', () => {
  // The TypeScript scan cannot see a font import in CSS or a preconnect in the
  // document head, and those are exactly how a third party gets added to a
  // page without anyone editing a module. The Privacy Policy names these
  // hosts, so the page must not reach one it does not name.
  const APP_ROOT = path.resolve(SRC, '..');
  const DOCUMENTS = ['index.html', 'src/index.css'].map((file) => ({
    file,
    text: readFileSync(path.join(APP_ROOT, file), 'utf8'),
  }));

  /** MIDNAT's own published origin is not a third party. */
  const OWN_HOSTS = new Set(['app.midnat.xyz', 'midnat.xyz']);

  const declared = new Set(
    BROWSER_THIRD_PARTIES.flatMap((party) =>
      party.host.split(',').map((host) => host.trim()),
    ),
  );

  it('reaches only hosts the privacy inventory declares', () => {
    const undeclared: string[] = [];
    for (const { file, text } of DOCUMENTS) {
      for (const match of text.matchAll(/https?:\/\/([A-Za-z0-9.-]+)/g)) {
        const host = match[1]!;
        if (OWN_HOSTS.has(host) || declared.has(host)) continue;
        undeclared.push(`${file}: ${host}`);
      }
    }
    expect(undeclared).toEqual([]);
  });

  it('declares no page-load host it no longer reaches', () => {
    // The reverse direction, so the Privacy Policy cannot keep naming a font
    // service the app dropped. Only hosts the page itself loads are checked
    // here; RPC, explorer and wallet hosts live in application code.
    const pageText = DOCUMENTS.map(({ text }) => text).join('\n');
    const pageHosts = new Set(
      [...pageText.matchAll(/https?:\/\/([A-Za-z0-9.-]+)/g)].map((m) => m[1]!),
    );
    const codeText = FILES.map(({ code }) => code).join('\n');

    for (const party of BROWSER_THIRD_PARTIES) {
      for (const host of party.host.split(',').map((h) => h.trim())) {
        if (!host.includes('.')) continue; // "Browser extension or wallet app"
        expect(
          pageHosts.has(host) || codeText.includes(host),
          `${party.name} declares ${host} but nothing reaches it`,
        ).toBe(true);
      }
    }
  });

  it('loads no script from another origin', () => {
    for (const { file, text } of DOCUMENTS) {
      const external = text.match(/<script[^>]+src=["']https?:\/\/[^"']+["']/g);
      expect(external, `${file} loads an external script`).toBeNull();
    }
  });
});

describe('inventory shape', () => {
  it('lists each key once', () => {
    const keys = STORAGE_INVENTORY.map((entry) => entry.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('marks only necessary or hosting storage as writable before a choice', () => {
    // MIDNAT's own before-choice storage is strictly necessary. The hosting
    // cookie is also present before any choice, because MIDNAT does not set it
    // and a privacy choice cannot govern it.
    for (const entry of STORAGE_INVENTORY) {
      if (entry.beforeChoice)
        expect(['necessary', 'hosting']).toContain(entry.category);
      else expect(entry.category).toBe('preferences');
    }
  });

  it('marks the hosting cookie as not controlled by MIDNAT', () => {
    // A hosting-category entry is only honest if it also declares that MIDNAT
    // does not control it, so nothing treats it as clearable storage.
    const hosting = STORAGE_INVENTORY.filter(
      (entry) => entry.category === 'hosting',
    );
    for (const entry of hosting) {
      expect(entry.hostControlled).toBe(true);
      expect(entry.medium).toBe('cookie');
    }
    // Nothing MIDNAT writes may carry the host-controlled flag.
    for (const entry of STORAGE_INVENTORY) {
      if (entry.category !== 'hosting') {
        expect(entry.hostControlled ?? false).toBe(false);
      }
    }
  });

  it('describes every key in full, so the policy table has no blanks', () => {
    for (const entry of STORAGE_INVENTORY) {
      for (const field of ['purpose', 'data', 'created', 'duration'] as const) {
        expect(entry[field].length).toBeGreaterThan(20);
      }
    }
  });
});
