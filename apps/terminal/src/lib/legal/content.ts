/**
 * The legal documents, as data (directive sections 40, 54-57, 59-66, 76).
 *
 * Written as structured content rather than markdown or JSX prose for three
 * reasons that all pull the same way:
 *
 *  1. The storage tables are GENERATED from the inventory, so a key can never
 *     exist in the product and be missing from the Cookie Policy.
 *  2. A test can read every sentence MIDNAT publishes and fail the build on
 *     the patterns this product refuses to use: implied agreement by browsing,
 *     blanket disclaimers, and claims of compliance nobody verified.
 *  3. One renderer means one set of typography, one table treatment, and one
 *     mobile layout for five documents.
 *
 * Inline links use [[slug]] tokens, resolved by the renderer against the
 * document registry, so a renamed document cannot leave a dead link behind.
 *
 * The voice is MIDNAT's: specific, plain, and about this product. There is no
 * boilerplate here that would read the same for any other company, because
 * boilerplate is how a policy ends up describing things that do not exist.
 */
import {
  BROWSER_THIRD_PARTIES,
  SERVER_PROCESSORS,
  STORAGE_INVENTORY,
  RETIRED_KEYS,
} from '@/lib/privacy/inventory';
import type { StorageMedium } from '@/lib/privacy/inventory';
import { CONSENT_LIFETIME_DAYS } from '@/lib/privacy/consent';
import { NETWORK } from '@/lib/wallet/chain';
import { RISK_KEY_POINTS } from './risk-points';
import type { LegalSlug } from './documents';

export type Block =
  | { readonly kind: 'p'; readonly text: string }
  | { readonly kind: 'list'; readonly items: readonly string[] }
  | { readonly kind: 'note'; readonly text: string }
  | {
      readonly kind: 'table';
      readonly caption?: string;
      readonly columns: readonly string[];
      readonly rows: readonly (readonly string[])[];
    }
  /** Renders the control that opens the Privacy Center. */
  | { readonly kind: 'privacy-settings' };

export interface Section {
  readonly id: string;
  readonly heading: string;
  readonly blocks: readonly Block[];
}

/**
 * One label per medium, exhaustively. A two-way conditional here printed the
 * hosting cookie as session storage, which made the cookie table contradict
 * the paragraph above it; a record keyed by the union cannot miss a medium
 * without failing the typecheck.
 */
const STORAGE_MEDIUM_LABEL: Record<StorageMedium, string> = {
  localStorage: 'Local storage',
  sessionStorage: 'Session storage',
  cookie: 'Cookie',
};

const storageRows = (category: 'necessary' | 'preferences' | 'hosting') =>
  STORAGE_INVENTORY.filter((entry) => entry.category === category).map(
    (entry) => [
      entry.key,
      STORAGE_MEDIUM_LABEL[entry.medium],
      entry.data,
      entry.purpose,
      entry.duration,
    ],
  );

const STORAGE_COLUMNS = [
  'Key',
  'Where',
  'What it holds',
  'Why it exists',
  'How long',
] as const;

const riskBlocks = (id: string): readonly Block[] => {
  const point = RISK_KEY_POINTS.find((entry) => entry.id === id);
  return point ? [{ kind: 'p', text: point.body }] : [];
};

/* ------------------------------------------------------------------ */
/* Terms of Use                                                        */
/* ------------------------------------------------------------------ */

const TERMS: readonly Section[] = [
  {
    id: 'what-midnat-is',
    heading: 'What MIDNAT is',
    blocks: [
      {
        kind: 'p',
        text: `MIDNAT is an interface to a set of smart contracts deployed on ${NETWORK.label}. Those contracts offer synthetic perpetual exposure to equity reference prices. This terminal reads chain state, prepares transactions, and hands them to your wallet to sign.`,
      },
      {
        kind: 'p',
        text: 'MIDNAT is not a broker, an exchange that holds your assets, a custodian, a bank or an investment adviser. It never holds your funds, it cannot move them, and it cannot act for you. There is no account to open and no identity check to pass, because there is nothing for MIDNAT to hold on your behalf.',
      },
      {
        kind: 'p',
        text: 'These terms cover this interface and your use of it. The contracts enforce their own rules on chain, and those rules apply whatever any screen says.',
      },
    ],
  },
  {
    id: 'testnet',
    heading: 'This deployment is a test network',
    blocks: [
      {
        kind: 'p',
        text: `MIDNAT currently runs on ${NETWORK.label}. The collateral is a test token with no monetary value, so nothing you gain or lose here is money. The [[testnet]] sets out what that means in practice.`,
      },
    ],
  },
  {
    id: 'your-responsibility',
    heading: 'What is yours to carry',
    blocks: [
      {
        kind: 'list',
        items: [
          'Your wallet and your keys. MIDNAT cannot recover them, cannot reverse a transaction, and cannot restore access to funds.',
          'Whether using this software is lawful where you are, and any tax consequence of doing so. MIDNAT does not check, and cannot advise.',
          'The parameters of every action you take: size, leverage, direction, price and the collateral you commit.',
        ],
      },
      {
        kind: 'p',
        text: 'MIDNAT does not verify identity, does not create an account, and holds nothing it could return to you.',
      },
    ],
  },
  {
    id: 'transactions',
    heading: 'Your transactions',
    blocks: [
      {
        kind: 'p',
        text: 'Every economic action is a transaction you sign yourself. MIDNAT simulates each one first and refuses to submit one that cannot succeed. That removes a class of failed transactions, and it is not a promise about the outcome of the ones that do go through.',
      },
      {
        kind: 'p',
        text: 'Once a transaction is submitted it belongs to the network and the protocol. MIDNAT cannot cancel it, amend it, or reverse it. Where a submitted transaction cannot be observed, the terminal says the outcome is unknown rather than guessing at success or failure.',
      },
    ],
  },
  {
    id: 'intelligence',
    heading: 'MIDNAT Intelligence',
    blocks: [
      {
        kind: 'p',
        text: 'MIDNAT Intelligence explains market, order, position and portfolio context in words. It is produced by AI models, it can be wrong, incomplete or out of date, and it is not financial advice or a recommendation.',
      },
      {
        kind: 'p',
        text: 'It never places an order. Where it proposes one, the proposal is filled into the order ticket for you to change, discard or submit, and submitting still requires your signature.',
      },
    ],
  },
  {
    id: 'acknowledgement',
    heading: 'The acknowledgement before a first action',
    blocks: [
      {
        kind: 'p',
        text: 'Before a first trade, deposit, withdrawal or claim, MIDNAT asks you to confirm that you understand four specific risks and that you agree to these terms. It is asked once per browser, and again only if these documents change materially or the network changes.',
      },
      {
        kind: 'p',
        text: 'That acknowledgement authorizes nothing on its own. Your wallet signature is the only thing that ever moves value. See the [[risk]] for what is being acknowledged.',
      },
    ],
  },
  {
    id: 'availability',
    heading: 'Production-grade protocol on a test network',
    blocks: [
      {
        kind: 'p',
        text: 'The deployed contracts enforce trading, liquidity, oracle and settlement rules on chain. This testnet deployment may be paused, upgraded, redeployed or reset. Markets can be added or delisted, and a market that is listed for reference may not be tradable. There is no uptime commitment, and no promise that any position, balance or piece of history survives a redeployment of the network or the contracts. Test collateral has no monetary value; mainnet is an institutional scale program.',
      },
    ],
  },
  {
    id: 'as-is',
    heading: 'The software is provided as it is',
    blocks: [
      {
        kind: 'p',
        text: 'MIDNAT is provided as it is, without warranty of any kind. Published MIDNAT source is offered under its open source licence, and that licence governs the code itself.',
      },
      {
        kind: 'p',
        text: 'This document does not ask you to give up rights you cannot give up, and it does not move responsibility for MIDNAT\u2019s own conduct onto you. What it does say is plain: software that talks to a public blockchain can fail, and value committed to a protocol can be lost. On this deployment that value is test collateral.',
      },
    ],
  },
  {
    id: 'limits',
    heading: 'What this document does not do',
    blocks: [
      {
        kind: 'p',
        text: 'It is not legal advice, and it does not claim compliance with any particular regulation, framework or jurisdiction. MIDNAT has not been reviewed or approved by any financial regulator.',
      },
      {
        kind: 'p',
        text: 'It states no governing law and no dispute process, because stating one that has not been decided would be worse than saying nothing. MIDNAT is a testnet deployment with no real value at stake. Before any deployment where value is real, these terms need review by qualified counsel and this section replaced with the outcome.',
      },
    ],
  },
  {
    id: 'changes',
    heading: 'Changes to these terms',
    blocks: [
      {
        kind: 'p',
        text: 'Each document carries a version. A material change moves the version and MIDNAT asks for the acknowledgement again before your next economic action. An editorial change, such as clearer wording, updates the date at the top and asks nothing, because pretending a comma is a new agreement teaches people to click without reading.',
      },
    ],
  },
];

/* ------------------------------------------------------------------ */
/* Risk Disclosure                                                     */
/* ------------------------------------------------------------------ */

const RISK: readonly Section[] = [
  {
    id: 'not-advice',
    heading: 'This is not advice',
    blocks: [
      {
        kind: 'p',
        text: 'Nothing in MIDNAT, including anything MIDNAT Intelligence writes, is financial, investment, legal or tax advice, and nothing here is a recommendation to take a position. What follows is a description of how you can lose value here, written so you can decide for yourself.',
      },
    ],
  },
  {
    id: 'synthetic',
    heading: 'Synthetic exposure, not ownership',
    blocks: [
      ...riskBlocks('synthetic'),
      {
        kind: 'p',
        text: 'The reference price comes from signed reports built on Pyth data. It can differ from the price you see at a broker, particularly outside the hours when the underlying market trades.',
      },
    ],
  },
  {
    id: 'leverage',
    heading: 'Leverage, margin and liquidation',
    blocks: [
      ...riskBlocks('leverage'),
      {
        kind: 'p',
        text: 'Liquidation is performed by the protocol under its own rules. It does not wait for you to be at your desk, it does not ask, and a fast move can take a position out before you can react. Losing the entire collateral behind a position is a normal outcome of leverage, not an edge case.',
      },
    ],
  },
  {
    id: 'funding',
    heading: 'Funding',
    blocks: [
      {
        kind: 'p',
        text: 'A perpetual has no expiry, so funding keeps it anchored to the reference. Funding accrues while a position is open and changes its economics over time. It can work for you or against you, and it is charged whether the position is winning or losing.',
      },
    ],
  },
  {
    id: 'reference',
    heading: 'Reference price risk',
    blocks: [
      {
        kind: 'p',
        text: 'Marks, liquidations and settlement all depend on the reference feed. A feed can be delayed, can be unavailable, and can be stale outside market hours. MIDNAT shows the state of the feed rather than hiding it, and the protocol rejects actions priced on a report that is too old.',
      },
      {
        kind: 'p',
        text: 'A reference that is late or wrong can therefore stop you acting when you want to, or move a position against you when the underlying market has not moved at all.',
      },
    ],
  },
  {
    id: 'liquidity',
    heading: 'Vault liquidity and deferred claims',
    blocks: [
      {
        kind: 'p',
        text: 'The vault is the counterparty to traders. When a payout is larger than the cash the vault has available, the protocol records the shortfall as a deferred claim to be settled when liquidity allows. A deferred claim is a claim you keep in full, ahead of liquidity providers, and it is still a wait: money you expected may not arrive when you expected it.',
      },
    ],
  },
  {
    id: 'liquidity-providers',
    heading: 'If you provide liquidity',
    blocks: [
      {
        kind: 'p',
        text: 'Depositing into the vault means taking the other side of trader performance. When traders win, the vault pays, and the value of a share can fall. Withdrawals depend on the cash the vault has available at that moment, so a withdrawal is not guaranteed to be immediate.',
      },
    ],
  },
  {
    id: 'technology',
    heading: 'Smart contract and infrastructure risk',
    blocks: [
      {
        kind: 'p',
        text: 'Smart contracts can contain defects, including defects that survive review. Keepers, oracles, RPC endpoints and the network itself can fail, stall or be congested, and an interface can display something the chain does not agree with. Contracts on this deployment may be upgraded or replaced.',
      },
    ],
  },
  {
    id: 'intelligence',
    heading: 'AI output risk',
    blocks: [
      {
        kind: 'p',
        text: 'MIDNAT Intelligence produces language, not certainty. It can be confidently wrong, it can miss something that matters, and it works from data that can itself be stale. Treat it as one input into your own judgment, never as a reason to skip your own reading of the numbers.',
      },
    ],
  },
  {
    id: 'testnet',
    heading: 'Testnet',
    blocks: [
      ...riskBlocks('limits'),
      { kind: 'p', text: 'The [[testnet]] covers this in full.' },
    ],
  },
  {
    id: 'authorization',
    heading: 'You authorize every action',
    blocks: [...riskBlocks('authorization')],
  },
];

/* ------------------------------------------------------------------ */
/* Testnet Disclosure                                                  */
/* ------------------------------------------------------------------ */

const TESTNET: readonly Section[] = [
  {
    id: 'where',
    heading: 'Where MIDNAT runs',
    blocks: [
      {
        kind: 'p',
        text: `This deployment runs on ${NETWORK.label}, chain id ${NETWORK.chainIdHex}. Every contract address the terminal uses is shown in the on-chain proof surface, and every transaction is visible on the public explorer.`,
      },
    ],
  },
  {
    id: 'not-money',
    heading: 'Nothing here is money',
    blocks: [
      {
        kind: 'p',
        text: 'Collateral on this deployment is a test token, obtained from a faucet, with no monetary value and no exchange rate. Profit here is not income and loss here is not a loss of money. Treat every number as a rehearsal.',
      },
      {
        kind: 'p',
        text: 'Anyone offering to buy, sell or exchange balances from this deployment for real value is running a scam.',
      },
    ],
  },
  {
    id: 'impermanence',
    heading: 'A test network can disappear',
    blocks: [
      {
        kind: 'p',
        text: 'Test networks are reset, contracts are redeployed, and deployments are replaced. Positions, balances, history and deferred claims can vanish with them, and MIDNAT cannot restore them. Nothing on this deployment should be treated as a record you will still have next month.',
      },
    ],
  },
  {
    id: 'still-real',
    heading: 'What is still real',
    blocks: [
      {
        kind: 'p',
        text: 'Your wallet address and every transaction you sign are public while the chain persists, and they are permanent in the sense that MIDNAT cannot remove them. The habits you build here are real too: the same signature prompt on a mainnet deployment moves real value.',
      },
    ],
  },
  {
    id: 'mainnet',
    heading: 'Mainnet is an institutional scale program',
    blocks: [
      {
        kind: 'p',
        text: 'The current deployment is testnet; a mainnet deployment with real value is an institutional scale program on top of the same on-chain protocol. The acknowledgement you gave here is recorded against this network. It does not carry over to a different deployment: MIDNAT asks again, because agreeing to trade test tokens is not agreeing to trade money.',
      },
    ],
  },
];

/* ------------------------------------------------------------------ */
/* Privacy Policy                                                      */
/* ------------------------------------------------------------------ */

const PRIVACY: readonly Section[] = [
  {
    id: 'summary',
    heading: 'In short',
    blocks: [
      {
        kind: 'list',
        items: [
          'There is no account. MIDNAT never asks for a name, an email address, a phone number or a document.',
          'MIDNAT\u2019s own code sets no cookies, and there is no analytics, advertising or third party tracking anywhere in the product. The hosting platform that serves the site sets one technical cookie for request routing, which MIDNAT does not control and cannot switch off from application code. It is named in the [[cookies]].',
          'Your questions to MIDNAT Intelligence are answered by a model provider and are not stored by MIDNAT.',
          'Your wallet address is public chain data. MIDNAT reads it to show you your own positions, and never keeps it in your browser.',
          'What MIDNAT does keep is a small amount of storage in this browser, listed key by key in the [[cookies]].',
        ],
      },
    ],
  },
  {
    id: 'no-account',
    heading: 'MIDNAT has no accounts',
    blocks: [
      {
        kind: 'p',
        text: 'There is no sign up, no login, no password and no profile. There is no users table in any MIDNAT database, because MIDNAT has no concept of a user to store.',
      },
    ],
  },
  {
    id: 'wallet',
    heading: 'Your wallet address',
    blocks: [
      {
        kind: 'p',
        text: 'When you connect a wallet, MIDNAT learns the address your wallet chooses to share. It uses that address to read your positions, balances and history from the chain, and to build transactions for you to sign.',
      },
      {
        kind: 'p',
        text: 'The address is held in memory for the session. It is not written into browser storage, it is not attached to your questions to Intelligence, and it is not used to build a profile. Addresses do appear in MIDNAT\u2019s own record of chain events, which mirrors data that is already public on the blockchain.',
      },
      {
        kind: 'p',
        text: 'A wallet address can be linked to a person by anyone who observes enough transactions. That is a property of public blockchains, not of MIDNAT, and it applies wherever you use that address.',
      },
    ],
  },
  {
    id: 'intelligence',
    heading: 'What happens when you ask MIDNAT Intelligence',
    blocks: [
      {
        kind: 'p',
        text: 'Your question travels to the MIDNAT server with the context the answer needs: the market, the order you are drafting or the position you are looking at, and whether a wallet is connected as a yes or no. Your wallet address does not travel with it.',
      },
      {
        kind: 'p',
        text: 'The server sends it to a third-party AI gateway, which routes it to OpenRouter, where the model runs. MIDNAT does not store your question or the answer: neither is written to a database or a log file. Those providers handle the request under their own terms and retention, which MIDNAT does not control.',
      },
    ],
  },
  {
    id: 'fair-use',
    heading: 'Keeping shared capacity fair',
    blocks: [
      {
        kind: 'p',
        text: 'Model calls cost money, so MIDNAT limits how much any one client can use. To do that it needs to tell clients apart without knowing who they are.',
      },
      {
        kind: 'p',
        text: 'The server takes whichever identifier it has, in order of preference: a random session id generated in your browser, otherwise a connected wallet address, otherwise your IP address. It hashes that value with a server side secret and keeps only the truncated hash, together with counts and timestamps. The raw session id, address or IP is not stored in the usage ledger, and the hash cannot be reversed back into them.',
      },
      {
        kind: 'p',
        text: `The ledger refills each client\u2019s allowance on a rolling 24 hour basis. There is no automatic deletion job for old rows today, which is stated here rather than dressed up as a retention policy. Adding one is on the list before any deployment with real value.`,
      },
    ],
  },
  {
    id: 'logs',
    heading: 'Server logs',
    blocks: [
      {
        kind: 'p',
        text: 'The MIDNAT API writes an operational log line per request: a request id, the method, the path without its query string, and the status code. Authorization and cookie headers are redacted by the logger, and request bodies are not logged.',
      },
      {
        kind: 'p',
        text: 'Those lines go to standard output. The hosting platform that runs the server can keep its own connection records, including IP addresses, in the ordinary course of serving traffic. That is outside MIDNAT\u2019s logs and outside this policy.',
      },
    ],
  },
  {
    id: 'browser-storage',
    heading: 'Storage in your browser',
    blocks: [
      {
        kind: 'p',
        text: 'MIDNAT keeps a small number of first party keys in this browser, and only one optional category among them. Every key, what it holds and how long it lasts is listed in the [[cookies]].',
      },
      {
        kind: 'p',
        text: 'The hosting platform that serves this deployment also sets one routing cookie of its own. MIDNAT does not set it, does not read it, and cannot remove it from application code. It carries no MIDNAT data and is not used for analytics, advertising or profiling. It is named in full in the [[cookies]].',
      },
      { kind: 'privacy-settings' },
    ],
  },
  {
    id: 'third-parties',
    heading: 'Who else is involved',
    blocks: [
      {
        kind: 'p',
        text: 'Your browser contacts these parties while MIDNAT is open. None of them set MIDNAT storage, and none of them are analytics or advertising services.',
      },
      {
        kind: 'table',
        columns: ['Party', 'Host', 'When', 'What it sees'],
        rows: BROWSER_THIRD_PARTIES.map((party) => [
          party.name,
          party.host,
          party.reached,
          party.receives,
        ]),
      },
      {
        kind: 'p',
        text: 'The MIDNAT server talks to these on your behalf. Your browser never contacts them directly.',
      },
      {
        kind: 'table',
        columns: ['Party', 'Role', 'What it receives'],
        rows: SERVER_PROCESSORS.map((processor) => [
          processor.name,
          processor.role,
          processor.receives,
        ]),
      },
    ],
  },
  {
    id: 'chain',
    heading: 'What cannot be deleted',
    blocks: [
      {
        kind: 'p',
        text: 'Everything you sign is written to a public blockchain. MIDNAT cannot edit or remove it, and neither can anyone else. Any promise to delete on-chain history would be a promise nobody can keep.',
      },
    ],
  },
  {
    id: 'your-choices',
    heading: 'What you can do',
    blocks: [
      {
        kind: 'list',
        items: [
          'Change or withdraw the optional storage choice at any time in Privacy settings. Withdrawal deletes those keys immediately.',
          'Disconnect your wallet, which removes the stored wallet provider id and ends the session.',
          'Clear site data in your browser, which removes every MIDNAT key including the necessary ones.',
          'Send a Global Privacy Control or Do Not Track signal. MIDNAT reads either as a request to keep optional storage off, and does not ask again.',
        ],
      },
      {
        kind: 'p',
        text: 'MIDNAT does not operate a support desk, and it holds no personal record it could look up, export or delete on request: there is no account, no email address and no profile to find. A contact route for privacy questions is a remaining decision before any deployment with real value.',
      },
    ],
  },
  {
    id: 'changes',
    heading: 'Changes to this policy',
    blocks: [
      {
        kind: 'p',
        text: `A material change to what MIDNAT stores or why moves the policy version. A purpose added after your last choice starts at its own default and is listed in Privacy settings, where you can turn it off. If you have turned optional storage off on this device, nothing new arrives switched on. An acceptance stands for ${CONSENT_LIFETIME_DAYS} days and then returns to the default; a refusal does not expire.`,
      },
    ],
  },
];

/* ------------------------------------------------------------------ */
/* Cookie and Storage Policy                                           */
/* ------------------------------------------------------------------ */

const COOKIES: readonly Section[] = [
  {
    id: 'no-cookies',
    heading: 'MIDNAT sets no cookies of its own',
    blocks: [
      {
        kind: 'p',
        text: 'A cookie is data a site stores in your browser and sends back to a server with every request. MIDNAT\u2019s application code sets none, and the MIDNAT API sets none: no session cookie, no preference cookie, no analytics cookie.',
      },
      {
        kind: 'p',
        text: 'What MIDNAT uses instead is local storage and session storage. Both stay in your browser and are never transmitted automatically. One value is sent deliberately, as a header, and it is named below.',
      },
      {
        kind: 'p',
        text: 'One cookie does still reach your browser, and MIDNAT does not set it: the hosting platform that serves this deployment sets a routing cookie of its own. MIDNAT does not control it and cannot remove it from application code. It is named in full in its own section below, so this page is not read as a claim that no cookie exists.',
      },
    ],
  },
  {
    id: 'necessary',
    heading: 'Strictly necessary storage',
    blocks: [
      {
        kind: 'p',
        text: 'These keys make the terminal work. They are written whether or not you allow optional storage, because without them MIDNAT cannot remember your privacy choice, keep your wallet session, or stop one visitor from exhausting shared Intelligence capacity.',
      },
      {
        kind: 'table',
        columns: [...STORAGE_COLUMNS],
        rows: storageRows('necessary'),
      },
      {
        kind: 'note',
        text: 'The fair use id is the one value MIDNAT deliberately sends to its own API, as a request header. The server hashes it with a secret before it is used or recorded.',
      },
    ],
  },
  {
    id: 'optional',
    heading: 'Optional storage',
    blocks: [
      {
        kind: 'p',
        text: 'One optional category exists: interface preferences. It is on by default, because it is device-local memory of your own theme, chart workspace and drawings, and nothing in it leaves this browser. Turning it off in the Privacy Center deletes those keys immediately, and MIDNAT remembers the refusal rather than asking again later. If your browser sends Global Privacy Control or Do Not Track, the category starts off instead. The terminal works the same either way.',
      },
      {
        kind: 'table',
        columns: [...STORAGE_COLUMNS],
        rows: storageRows('preferences'),
      },
      { kind: 'privacy-settings' },
    ],
  },
  {
    id: 'hosting',
    heading: 'A cookie the hosting platform sets',
    blocks: [
      {
        kind: 'p',
        text: 'The hosting platform that serves this deployment sets one cookie of its own. It arrives on every response, including responses from the MIDNAT API. MIDNAT does not set it, does not read it, and cannot remove it from application code, so it is named here rather than left out. It carries no MIDNAT data and is not used for analytics, advertising or profiling.',
      },
      {
        kind: 'table',
        columns: [...STORAGE_COLUMNS],
        rows: storageRows('hosting'),
      },
      {
        kind: 'note',
        text: 'Because MIDNAT does not set this cookie, the Privacy Center cannot switch it off or delete it. Clearing site data in your browser removes it along with everything else on this origin.',
      },
    ],
  },
  {
    id: 'injected-script',
    heading: 'A script tag the hosting platform injects',
    blocks: [
      {
        kind: 'p',
        text: 'The hosting platform injects a feedback-widget script tag into the served page. It is not in the MIDNAT source and not in the build output. The page\u2019s own content security policy allows scripts only from this origin, so the browser refuses to load the injected script and it never runs. MIDNAT sends it no data. If the hosting platform stops injecting it, nothing on this page changes, because it does not execute either way.',
      },
    ],
  },
  {
    id: 'no-tracking',
    heading: 'What is not here',
    blocks: [
      {
        kind: 'p',
        text: 'There is no analytics category on this page, and no marketing category, because MIDNAT contains neither. No analytics service, no tag manager, no advertising pixel, no session recorder, no cross site identifier and no fingerprinting. If any of that is ever added, it becomes a new optional category with its own switch, off by default, and this page changes with it.',
      },
    ],
  },
  {
    id: 'retired',
    heading: 'Keys MIDNAT removes',
    blocks: [
      {
        kind: 'p',
        text: `Earlier versions of the terminal wrote keys that nothing reads any more: ${RETIRED_KEYS.join(', ')}. MIDNAT deletes them on load, whatever you chose, because removing storage never needs permission.`,
      },
    ],
  },
  {
    id: 'third-party',
    heading: 'Connections that are not storage',
    blocks: [
      {
        kind: 'p',
        text: 'Loading MIDNAT contacts a few other hosts, for fonts and for the blockchain. They set no MIDNAT storage, and they are listed in the [[privacy]] with what each one sees. They are named here so this page is not read as a claim that nothing leaves your browser.',
      },
    ],
  },
  {
    id: 'choices',
    heading: 'Changing your choice',
    blocks: [
      {
        kind: 'list',
        items: [
          'Privacy settings, in the footer and under More, changes the optional category at any time. It applies immediately.',
          `Turning optional storage off is remembered for good: it does not lapse after ${CONSENT_LIFETIME_DAYS} days the way an acceptance does, so storage you removed does not quietly return.`,
          'A Global Privacy Control or Do Not Track signal from your browser keeps optional storage off, whatever the default would otherwise be.',
          'Clearing site data in your browser removes every MIDNAT key, including the record of your choice, so the next visit starts at the defaults again: interface memory on, unless your browser sends a privacy signal.',
        ],
      },
    ],
  },
];

export const LEGAL_CONTENT: Record<LegalSlug, readonly Section[]> = {
  terms: TERMS,
  risk: RISK,
  testnet: TESTNET,
  privacy: PRIVACY,
  cookies: COOKIES,
};
