import { describe, expect, it } from 'vitest';
import { LEGAL_CONTENT, type Block, type Section } from './content';
import {
  COOKIE_VERSION,
  LEGAL_DOCUMENTS,
  PRIVACY_VERSION,
  RISK_VERSION,
  TERMS_VERSION,
  TESTNET_VERSION,
  isLegalSlug,
  type LegalSlug,
} from './documents';
import { RISK_KEY_POINTS } from './risk-points';
import {
  BROWSER_THIRD_PARTIES,
  HOSTING_KEYS,
  SERVER_PROCESSORS,
  STORAGE_INVENTORY,
} from '@/lib/privacy/inventory';

/**
 * A copy audit that runs. Legal text is the one part of a product that can be
 * wrong without crashing, so every sentence MIDNAT publishes is walked here:
 * banned promises, banned implied agreement, and the interface copy contract.
 */

function blockText(block: Block): string[] {
  switch (block.kind) {
    case 'p':
    case 'note':
      return [block.text];
    case 'list':
      return [...block.items];
    case 'table':
      return [
        ...(block.caption ? [block.caption] : []),
        ...block.columns,
        ...block.rows.flat(),
      ];
    case 'privacy-settings':
      return [];
  }
}

function sentences(sections: readonly Section[]): string[] {
  return sections.flatMap((section) => [
    section.heading,
    ...section.blocks.flatMap(blockText),
  ]);
}

const SLUGS = Object.keys(LEGAL_CONTENT) as LegalSlug[];
const ALL: { slug: LegalSlug; text: string }[] = SLUGS.map((slug) => ({
  slug,
  text: sentences(LEGAL_CONTENT[slug]).join('\n'),
}));

describe('document set', () => {
  it('publishes exactly the documents the index lists', () => {
    expect(SLUGS.sort()).toEqual(LEGAL_DOCUMENTS.map((doc) => doc.slug).sort());
  });

  it('gives every document sections with unique ids and real content', () => {
    for (const slug of SLUGS) {
      const sections = LEGAL_CONTENT[slug];
      expect(sections.length).toBeGreaterThan(3);
      const ids = sections.map((section) => section.id);
      expect(new Set(ids).size).toBe(ids.length);
      for (const section of sections) {
        expect(section.heading.length).toBeGreaterThan(2);
        expect(section.blocks.length).toBeGreaterThan(0);
      }
    }
  });

  it('versions every document with an ISO date', () => {
    for (const version of [
      TERMS_VERSION,
      RISK_VERSION,
      TESTNET_VERSION,
      PRIVACY_VERSION,
      COOKIE_VERSION,
    ]) {
      expect(version).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });

  it('resolves every cross reference to a document that exists', () => {
    for (const { slug, text } of ALL) {
      for (const match of text.matchAll(/\[\[([a-z-]+)\]\]/g)) {
        const target = match[1]!;
        expect(isLegalSlug(target), `${slug} links to ${target}`).toBe(true);
      }
    }
  });
});

describe('banned copy', () => {
  it('uses no em dash, per the interface copy contract', () => {
    for (const { slug, text } of ALL) {
      expect(text.includes('\u2014'), `${slug} contains an em dash`).toBe(false);
    }
  });

  it('never claims agreement from mere use', () => {
    // Acknowledgement is an explicit act. Copy that says otherwise would make
    // the four checkboxes decorative.
    const implied =
      /by (continuing|using|accessing|browsing|visiting)[^.]{0,60}(you agree|you accept|constitutes)/i;
    for (const { slug, text } of ALL) {
      expect(implied.test(text), `${slug} implies agreement from use`).toBe(false);
    }
  });

  it('makes no blanket liability waiver', () => {
    const banned = [
      'hold harmless',
      'assume all risk',
      'waive all',
      'all liability',
      'any and all claims',
      'in no event shall',
    ];
    for (const { slug, text } of ALL) {
      const lower = text.toLowerCase();
      for (const phrase of banned) {
        expect(lower.includes(phrase), `${slug} contains "${phrase}"`).toBe(false);
      }
    }
  });

  it('claims compliance with no framework', () => {
    // MIDNAT states what it does. A compliance claim is a legal conclusion
    // this product is not in a position to publish.
    const banned =
      /(gdpr|ccpa|cpra|hipaa|pci|soc ?2|iso ?27001)[- ]?(compliant|compliance)|fully compliant|we comply with all|compliant with all/i;
    for (const { slug, text } of ALL) {
      expect(banned.test(text), `${slug} claims compliance`).toBe(false);
    }
  });

  it('promises no outcome, security or return', () => {
    const banned =
      /we guarantee|guaranteed (return|profit|yield|security|uptime)|100% (secure|safe|private)|military[- ]grade|bank[- ]grade|completely (safe|secure|anonymous)|risk[- ]free/i;
    for (const { slug, text } of ALL) {
      expect(banned.test(text), `${slug} makes a promise`).toBe(false);
    }
  });

  it('never calls MIDNAT storage a cookie', () => {
    const banned = /(we|midnat) use[s]? cookies|this (site|app) uses cookies/i;
    for (const { slug, text } of ALL) {
      expect(banned.test(text), `${slug} claims cookie use`).toBe(false);
    }
  });

  it('does not describe MIDNAT as regulated, licensed or advisory', () => {
    const banned =
      /(is|are) (a )?(regulated|licensed|registered)( |,|\.)|investment advice is|we advise you to (buy|sell)|financial advis(er|or) to you/i;
    for (const { slug, text } of ALL) {
      expect(banned.test(text), `${slug} claims a status`).toBe(false);
    }
  });

  it('carries no begging or sponsor language', () => {
    // Mainnet is positioned as an institutional scale program, not a plea for
    // money. Judge-facing copy never asks for funding, capital or a sponsor.
    const banned =
      /funded liquidity|launch capital|runway|\bgrant\b|need money|if okx|\binvestors?\b|\bsponsor/i;
    for (const { slug, text } of ALL) {
      expect(banned.test(text), `${slug} contains begging or sponsor language`).toBe(false);
    }
  });
});

describe('cookie and storage policy', () => {
  const cookies = ALL.find((entry) => entry.slug === 'cookies')!.text;

  it('names every key in the inventory', () => {
    for (const entry of STORAGE_INVENTORY) {
      expect(cookies).toContain(entry.key);
    }
  });

  it('says plainly that MIDNAT\u2019s own code sets no cookies', () => {
    expect(/(sets no cookies of its own|application code sets none|sets none)/i.test(cookies)).toBe(true);
  });

  it('separates necessary storage from optional storage', () => {
    expect(/necessary/i.test(cookies)).toBe(true);
    expect(/optional/i.test(cookies)).toBe(true);
  });

  it('names the hosting cookie the live deployment actually sets', () => {
    // A live browser receives one cookie, set by the hosting platform. The
    // policy must name it and its purpose, or it reads as a false claim that
    // no cookie exists.
    for (const key of HOSTING_KEYS) {
      expect(cookies, 'the cookie policy must name the hosting cookie').toContain(key);
    }
    expect(HOSTING_KEYS.length).toBeGreaterThan(0);
    expect(/hosting platform/i.test(cookies)).toBe(true);
    expect(/routing/i.test(cookies)).toBe(true);
  });

  it('calls the hosting cookie a cookie in the table, not storage', () => {
    // The paragraph says cookie and the table said session storage, which is
    // the contradiction a reader would catch first. Every inventory entry is
    // rendered with its own medium's name.
    const tables = LEGAL_CONTENT.cookies
      .flatMap((section: Section) => section.blocks)
      .filter(
        (block): block is Extract<Block, { kind: 'table' }> =>
          block.kind === 'table',
      );
    const rows = tables.flatMap((table) => table.rows);
    for (const entry of STORAGE_INVENTORY) {
      const row = rows.find((candidate) => candidate[0] === entry.key);
      expect(row, `${entry.key} is not in any published table`).toBeDefined();
      const expected = { localStorage: 'Local storage', sessionStorage: 'Session storage', cookie: 'Cookie' }[
        entry.medium
      ];
      expect(row![1], `${entry.key} is published as the wrong medium`).toBe(expected);
    }
  });

  it('discloses the injected feedback-widget script honestly', () => {
    expect(/content security policy|content_security|refuses to load|never runs/i.test(cookies)).toBe(true);
  });

  it('makes no unqualified claim that MIDNAT sets no cookies', () => {
    // The live deployment does receive a cookie. Any sentence that says MIDNAT
    // "sets no cookies" (or the like) without qualifying it as MIDNAT's own
    // code, and without naming the hosting cookie, is false as a reader reads
    // it. Guard against that shape reappearing across every published sentence.
    const unqualified =
      /\bMIDNAT (sets|uses) no cookies\b(?!\s+of its own)/i;
    for (const { slug, text } of ALL) {
      expect(
        unqualified.test(text),
        `${slug} makes an unqualified "sets no cookies" claim the live deployment contradicts`,
      ).toBe(false);
    }
  });
});

describe('privacy policy', () => {
  const privacy = ALL.find((entry) => entry.slug === 'privacy')!.text;

  it('names every party the browser or the server reaches', () => {
    for (const party of BROWSER_THIRD_PARTIES) {
      expect(privacy).toContain(party.name);
    }
    for (const processor of SERVER_PROCESSORS) {
      expect(privacy).toContain(processor.name);
    }
  });

  it('admits the IP address the fair-use ledger can fall back to', () => {
    expect(/ip address/i.test(privacy)).toBe(true);
  });

  it('offers the privacy control inside the document, not only in a menu', () => {
    const blocks = LEGAL_CONTENT.privacy.flatMap((section) => section.blocks);
    expect(blocks.some((block) => block.kind === 'privacy-settings')).toBe(true);
  });
});

describe('risk disclosure', () => {
  const risk = ALL.find((entry) => entry.slug === 'risk')!.text;

  it('carries every key point the acknowledgement screen shows', () => {
    for (const point of RISK_KEY_POINTS) {
      expect(risk).toContain(point.body);
    }
  });

  it('states that losses can reach the whole margin', () => {
    expect(/entire|whole|all of your margin|total loss/i.test(risk)).toBe(true);
  });
});

describe('testnet disclosure', () => {
  const testnet = ALL.find((entry) => entry.slug === 'testnet')!.text;

  it('says the tokens have no value', () => {
    expect(/no (monetary |real |market )?value/i.test(testnet)).toBe(true);
  });

  it('warns that testnet state can be reset', () => {
    expect(/reset|wiped|redeploy/i.test(testnet)).toBe(true);
  });
});
