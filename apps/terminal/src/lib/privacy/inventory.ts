/**
 * The technical storage inventory (privacy directive sections 4, 61, 77).
 *
 * This file is the ONE place that describes what MIDNAT stores in a browser.
 * The Cookie and Storage Policy table is generated from it, the Privacy Center
 * lists categories from it, withdrawal clears exactly the keys marked optional,
 * and a test walks the source tree to prove no key exists that is not listed
 * here. Copy is written from this inventory, never the other way round.
 *
 * Facts recorded here were established by reading the code, not by convention:
 *  - MIDNAT's application code sets no cookies. There is no document.cookie
 *    write in the app, no Set-Cookie on the API, and no session middleware.
 *  - There is no analytics, no tag manager, no advertising or marketing
 *    technology, no error-reporting SDK and no fingerprinting. Those
 *    categories are therefore absent below rather than present and empty.
 *  - Every key MIDNAT writes is first party, written by MIDNAT's own code on
 *    this origin.
 *  - The published deployment is served by a hosting platform that sets one
 *    cookie of its own for request routing. MIDNAT does not set it, does not
 *    read it, and cannot remove it from application code. It is recorded below
 *    as a 'hosting' entry so the policy never reads as a claim that no cookie
 *    reaches the browser. It is not clearable through withdrawal, because
 *    MIDNAT does not control it.
 */

export type StorageCategory = 'necessary' | 'preferences' | 'hosting';
export type StorageMedium = 'localStorage' | 'sessionStorage' | 'cookie';

export interface StorageEntry {
  /** Exact key as written by the code. */
  readonly key: string;
  readonly medium: StorageMedium;
  readonly category: StorageCategory;
  /** Why it exists, in reader-facing language. */
  readonly purpose: string;
  /** What is actually held in it. */
  readonly data: string;
  /** The action that creates it. */
  readonly created: string;
  /** How long it survives and what removes it. */
  readonly duration: string;
  /** True only for storage that may be written before any privacy choice. */
  readonly beforeChoice: boolean;
  /**
   * True only for storage MIDNAT neither sets nor controls, set by the hosting
   * platform. Withdrawal cannot clear it, so the Privacy Center must never
   * offer to. Absent or false on every key MIDNAT's own code writes.
   */
  readonly hostControlled?: boolean;
}

/**
 * Every key MIDNAT writes. `beforeChoice` is true only where the storage is
 * strictly necessary: the record of the privacy choice itself, the record of a
 * legal acknowledgement, the fair-use identity that keeps one visitor from
 * exhausting shared Intelligence capacity, and the wallet-session keys that
 * exist because the visitor asked to connect a wallet.
 */
export const STORAGE_INVENTORY: readonly StorageEntry[] = [
  {
    key: 'midnat.consent.v1',
    medium: 'localStorage',
    category: 'necessary',
    purpose:
      'Records the privacy choice you made, so MIDNAT honours it on every page and on every later visit.',
    data: 'Policy version, one true or false value per optional category, the time you chose, and where you chose it.',
    created: 'When you accept, reject or save a privacy choice.',
    duration:
      'An acceptance stands 12 months, then returns to the default. A refusal is kept until you change it. Removed when you clear site data.',
    beforeChoice: true,
  },
  {
    key: 'midnat.ack.v1',
    medium: 'localStorage',
    category: 'necessary',
    purpose:
      'Records that this browser acknowledged the Terms, Risk Disclosure and Testnet Disclosure before a first economic action.',
    data: 'The version of each document acknowledged, the network the acknowledgement was made on, and the time. No wallet address.',
    created:
      'When you complete the acknowledgement shown before your first trade, deposit or claim.',
    duration:
      'Until a document version or the network changes, or you clear site data.',
    beforeChoice: true,
  },
  {
    key: 'midnat.session.v1',
    medium: 'localStorage',
    category: 'necessary',
    purpose:
      'Fair-use identity for MIDNAT Intelligence. It separates one visitor from another so shared model capacity cannot be exhausted by a single client.',
    data: 'One random opaque string. It is not linked to a person, an account or a wallet.',
    created: 'On the first request to a MIDNAT Intelligence endpoint.',
    duration: 'Until you clear site data.',
    beforeChoice: true,
  },
  {
    key: 'midnat.wallet.v3',
    medium: 'localStorage',
    category: 'necessary',
    purpose:
      'Remembers which wallet you connected with, so the session can resume silently instead of asking again on every reload.',
    data: 'A wallet provider id such as okx or metamask. Never an address, never a key.',
    created: 'After you approve a wallet connection.',
    duration: 'Removed the moment you disconnect.',
    beforeChoice: true,
  },
  {
    key: 'midnat.wallet.handoff.v1',
    medium: 'sessionStorage',
    category: 'necessary',
    purpose:
      'Carries a mobile wallet handoff across the app switch, so returning from a wallet app lands you where you left.',
    data: 'Wallet provider id, the screen you left from, the kind of action, the market symbol, and a timestamp.',
    created: 'Only when you open a wallet app from MIDNAT on a phone.',
    duration:
      'Cleared on return, expires after 10 minutes, and ends with the browser tab.',
    beforeChoice: true,
  },
  {
    key: 'midnat.trading-account.unresolved.v1',
    medium: 'localStorage',
    category: 'necessary',
    purpose:
      'Prevents a Trading Account deposit or withdrawal from being submitted twice when X Layer has not yet returned a final receipt.',
    data:
      'Wallet address, transaction hash, transfer kind, selected direction and exact E6 amount. No private key or signature.',
    created:
      'Only after you submit a Trading Account transfer whose final chain outcome cannot yet be observed.',
    duration:
      'Removed as soon as X Layer reports a final receipt. If the network remains unavailable, it stays until the receipt is reconciled or you clear site data.',
    beforeChoice: true,
  },
  {
    key: 'midnat.theme.v1',
    medium: 'localStorage',
    category: 'preferences',
    purpose: 'Remembers whether you chose the dark or light interface.',
    data: 'The word dark or light.',
    created:
      'When you change the theme, if you allowed optional preference storage.',
    duration: 'Until you withdraw preference storage or clear site data.',
    beforeChoice: false,
  },
  {
    key: 'midnat.chart.prefs.v1',
    medium: 'localStorage',
    category: 'preferences',
    purpose:
      'Remembers your chart workspace: price scale mode, auto scale, bar countdown, drawing visibility and last interval.',
    data: 'Five interface settings. No market data, no order data, no identity.',
    created:
      'When you change a chart setting, if you allowed optional preference storage.',
    duration: 'Until you withdraw preference storage or clear site data.',
    beforeChoice: false,
  },
  {
    key: 'midnat.chart.drawings.v1',
    medium: 'localStorage',
    category: 'preferences',
    purpose:
      'Keeps the levels, Fibonacci retracements and risk plans you draw on a chart, per market.',
    data: 'Price values and local drawing ids that you created. Nothing is sent to MIDNAT servers.',
    created:
      'When you draw on a chart, if you allowed optional preference storage.',
    duration: 'Until you withdraw preference storage or clear site data.',
    beforeChoice: false,
  },
  {
    key: 'midnat.terminal.tab.v1',
    medium: 'localStorage',
    category: 'preferences',
    purpose:
      'Remembers whether the terminal panel was left on positions or history.',
    data: 'The word positions or history.',
    created:
      'When you switch that panel, if you allowed optional preference storage.',
    duration: 'Until you withdraw preference storage or clear site data.',
    beforeChoice: false,
  },
  {
    key: 'GAESA',
    medium: 'cookie',
    category: 'hosting',
    purpose:
      'Request routing for the hosting platform that serves the deployment. It keeps your requests going to the same server instance. MIDNAT does not set it, does not read it, and cannot remove it from application code.',
    data: 'An opaque routing value set by the hosting platform. It carries no MIDNAT data, no wallet address and no MIDNAT session id. It is not used for analytics, advertising or profiling.',
    created:
      'By the hosting platform on every response, including responses from the MIDNAT API. It is a first party cookie on this origin.',
    duration:
      'About 30 days from when it is set. Cleared when you clear site data. MIDNAT cannot delete it for you.',
    beforeChoice: true,
    hostControlled: true,
  },
];

/** Keys written only with consent, and removed the moment it is withdrawn. */
export const PREFERENCE_KEYS: readonly string[] = STORAGE_INVENTORY.filter(
  (entry) => entry.category === 'preferences',
).map((entry) => entry.key);

export const NECESSARY_KEYS: readonly string[] = STORAGE_INVENTORY.filter(
  (entry) => entry.category === 'necessary',
).map((entry) => entry.key);

/**
 * Keys set by the hosting platform, not by MIDNAT. Withdrawal must never touch
 * these: MIDNAT cannot delete a cookie it does not set, and pretending it can
 * would be a lie. They are here so the policy can name them, not so anything
 * can clear them.
 */
export const HOSTING_KEYS: readonly string[] = STORAGE_INVENTORY.filter(
  (entry) => entry.category === 'hosting',
).map((entry) => entry.key);

/**
 * Keys written by earlier versions of MIDNAT that nothing reads any more.
 * `theme` was written by the next-themes library before theme persistence
 * moved behind consent; the two older wallet keys predate the current wallet
 * session record. These are purged on boot and on withdrawal: deleting storage
 * is privacy positive and never needs permission. The list is exhaustive
 * because the policy page prints it.
 */
export const RETIRED_KEYS: readonly string[] = [
  'theme',
  'midnat.wallet',
  'midnat.wallet.v2',
];

export interface ThirdParty {
  readonly name: string;
  readonly host: string;
  readonly reached: string;
  readonly receives: string;
  readonly storage: string;
}

/**
 * Third parties the BROWSER contacts while MIDNAT is open. None of them are
 * storage: they are network connections, which a cookie policy must not
 * pretend are cookies (directive section 50). They are listed because any
 * connection reveals an IP address to the party at the other end.
 */
export const BROWSER_THIRD_PARTIES: readonly ThirdParty[] = [
  {
    name: 'Fontshare',
    host: 'api.fontshare.com',
    reached: 'On every page load, to fetch the Satoshi typeface.',
    receives: 'Your IP address and browser user agent.',
    storage: 'Sets no MIDNAT storage. Font files are cached by your browser.',
  },
  {
    name: 'Google Fonts',
    host: 'fonts.googleapis.com, fonts.gstatic.com',
    reached: 'On every page load, to fetch the JetBrains Mono typeface.',
    receives: 'Your IP address and browser user agent.',
    storage: 'Sets no MIDNAT storage. Font files are cached by your browser.',
  },
  {
    name: 'X Layer testnet RPC',
    host: 'testrpc.xlayer.tech',
    reached:
      'Whenever the terminal reads chain state or your wallet submits a transaction.',
    receives:
      'Your IP address, and the wallet address being read when a screen shows your positions or balance.',
    storage: 'Sets no MIDNAT storage.',
  },
  {
    name: 'OKX X Layer explorer',
    host: 'www.okx.com',
    reached: 'Only if you click a transaction or contract link.',
    receives: 'Nothing until you click, then the usual data any site receives.',
    storage: 'Sets no MIDNAT storage.',
  },
  {
    name: 'Your wallet',
    host: 'Browser extension or wallet app',
    reached: 'When you connect, switch network, or sign.',
    receives: 'The requests MIDNAT asks it to handle. It is your software, under your control.',
    storage: 'Its own, outside MIDNAT.',
  },
];

export interface ServerProcessor {
  readonly name: string;
  readonly role: string;
  readonly receives: string;
}

/**
 * Parties the MIDNAT SERVER talks to on your behalf. Your browser never
 * contacts them directly, so they set nothing in it, but a privacy policy has
 * to name them.
 */
export const SERVER_PROCESSORS: readonly ServerProcessor[] = [
  {
    // Named by function, not by the hosting platform's brand. Two parties are
    // in this hop and both are disclosed: the gateway MIDNAT's server calls,
    // and the router that runs the model behind it.
    name: 'OpenRouter, reached through a third-party AI gateway',
    role: 'Runs the models behind MIDNAT Intelligence.',
    receives:
      'The question you asked and the market, order or position context the answer needs. No wallet address, no MIDNAT session id, no IP address from your browser.',
  },
  {
    name: 'Pyth Network',
    role: 'Reference price feeds behind marks and history.',
    receives: 'Symbol and time range requests from the MIDNAT server. Nothing about you.',
  },
  {
    name: 'X Layer testnet RPC',
    role: 'Chain reads, oracle reports and keeper transactions.',
    receives:
      'Public chain queries. Where a screen shows your history, the address being queried travels with the call.',
  },
];
