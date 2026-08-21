/**
 * Document authority (directive sections 12, 31, 32, 33, 67).
 *
 * One canonical version per document, in one file. A version is MATERIAL: it
 * moves when the substance a reader relies on changes, not when a sentence is
 * tightened. Editorial edits move `updated` only, which is why re-acknowledgement
 * keys on the version and never on the date.
 *
 * Mainnet readiness: the acknowledgement record carries the network it was made
 * on, so a testnet acknowledgement can never silently become acceptance of a
 * different deployment's terms.
 */
import { NETWORK } from '@/lib/wallet/chain';

export const TERMS_VERSION = '2026-08-19';
export const RISK_VERSION = '2026-08-19';
export const TESTNET_VERSION = '2026-08-19';
export const PRIVACY_VERSION = '2026-08-19';
export const COOKIE_VERSION = '2026-08-19';

export type LegalSlug = 'terms' | 'risk' | 'testnet' | 'privacy' | 'cookies';

export const LEGAL_INDEX = '/legal';

export function legalRoute(slug: LegalSlug): string {
  return `${LEGAL_INDEX}/${slug}`;
}

/**
 * Full href including the artifact base path, for the places that must open a
 * document in a new tab rather than navigate: the acknowledgement screen, where
 * navigating away would throw away a reader's progress through the checkboxes.
 */
export function legalHref(slug: LegalSlug): string {
  const base = import.meta.env.BASE_URL || '/';
  return `${base.endsWith('/') ? base : `${base}/`}legal/${slug}`;
}

export interface LegalDocumentMeta {
  readonly slug: LegalSlug;
  readonly title: string;
  /** One line, used on the hub and in link rows. */
  readonly summary: string;
  readonly version: string;
  /** Display date for the last edit of any kind. */
  readonly updated: string;
}

export const LEGAL_DOCUMENTS: readonly LegalDocumentMeta[] = [
  {
    slug: 'terms',
    title: 'Terms of Use',
    summary: 'The conditions for using MIDNAT, and what MIDNAT does not do for you.',
    version: TERMS_VERSION,
    updated: '19 August 2026',
  },
  {
    slug: 'risk',
    title: 'Risk Disclosure',
    summary: 'How positions here can lose value, be liquidated, or pay out late.',
    version: RISK_VERSION,
    updated: '19 August 2026',
  },
  {
    slug: 'testnet',
    title: 'Testnet Disclosure',
    summary: 'What it means that MIDNAT currently runs on X Layer Testnet.',
    version: TESTNET_VERSION,
    updated: '19 August 2026',
  },
  {
    slug: 'privacy',
    title: 'Privacy Policy',
    summary: 'What MIDNAT processes, what it never asks for, and what leaves the browser.',
    version: PRIVACY_VERSION,
    updated: '19 August 2026',
  },
  {
    slug: 'cookies',
    title: 'Cookie and Storage Policy',
    summary: 'Every key MIDNAT writes in your browser, and how to change it.',
    version: COOKIE_VERSION,
    updated: '19 August 2026',
  },
];

export function legalDocumentMeta(slug: LegalSlug): LegalDocumentMeta {
  const found = LEGAL_DOCUMENTS.find((doc) => doc.slug === slug);
  if (!found) throw new Error(`Unknown legal document: ${slug}`);
  return found;
}

export function isLegalSlug(value: string): value is LegalSlug {
  return LEGAL_DOCUMENTS.some((doc) => doc.slug === value);
}

/**
 * The documents a first economic action asks the reader to acknowledge, and
 * the deployment that acknowledgement belongs to.
 */
export const ACKNOWLEDGEMENT_TARGET = {
  termsVersion: TERMS_VERSION,
  riskVersion: RISK_VERSION,
  testnetVersion: TESTNET_VERSION,
  network: NETWORK.chainIdHex,
} as const;
