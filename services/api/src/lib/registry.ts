/**
 * Midnat Market Registry.
 * The single authoritative, config-driven source of market identity, listing
 * status, risk tier and reference-feed wiring. Everything else (engine,
 * oracle, market views, routes) derives from this module. Adding or promoting
 * a market is a registry change, not a code hunt.
 *
 * Listing lifecycle: DRAFT -> SHADOW -> ACTIVE -> SUSPENDED/DELISTING.
 * SHADOW markets run the full pipeline (reference polling, candles, oracle
 * signing, anchoring) but are not exposed as tradeable in /markets.
 */

export type MarketStatus = "DRAFT" | "SHADOW" | "ACTIVE" | "SUSPENDED" | "DELISTING";

export type RiskTier = "STANDARD" | "ELEVATED" | "HIGH";

/**
 * Reference coverage capability (V2). 24_7 requires a live tokenized xstock
 * feed; SESSION_ONLY markets go honestly STALE outside listed sessions and
 * the policy engine blocks new exposure there instead of trading against a
 * frozen Friday print.
 */
export type ReferenceCoverage = "24_7" | "SESSION_ONLY";

export type Regime = "LIVE" | "AFTER_HOURS" | "WEEKEND" | "HALTED";

/**
 * Pyth Hermes feed ids per market (hex, no 0x prefix).
 * - rth/pre/post: Equity.US.{SYM}/USD listed-market session feeds (Mon-Fri).
 * - xstock: Crypto.{SYM}X/USD tokenized-equity feed, publishes 24/7.
 *   Absent for MSFT and INTC: no such feed exists on Hermes (verified
 *   2026-08-15). Their reference goes honestly STALE outside sessions.
 * The .ON overnight feeds are deliberately excluded: defined on Hermes but
 * empirically dead (last publish ~60 days old as of 2026-08-15).
 */
export interface ReferenceFeeds {
  rth: string;
  pre: string;
  post: string;
  xstock?: string;
  /**
   * Crypto.{SYM}X/{SYM}.RR redemption-rate feed (V2 P1 investigation,
   * verified live 2026-08-16). Publishes the issuer-declared redemption
   * entitlement of one token in underlying shares -- an administrative
   * NAV-style signal (conf~0, continuous republish, quasi-static value).
   * NFLX proves the semantics: 10.000000 exactly = one pre-split token
   * redeems 10 post-split shares. NEVER a pricing input; the RR monitor
   * uses it only for baseline-relative anomaly detection (directive: RR
   * must not silently redefine the authoritative reference).
   */
  rr?: string;
}

export interface MarketRecord {
  symbol: string;
  name: string;
  status: MarketStatus;
  tier: RiskTier;
  /** annualized volatility used ONLY by the labeled SIM fallback drift */
  simVol: number;
  /** fallback seed when both Hermes and Benchmarks are unreachable at boot */
  seedPrice: number;
  priceDecimals: number;
  feeds: ReferenceFeeds;
  /** declared capability; validated against feed wiring at module load */
  referenceCoverage: ReferenceCoverage;
}

export const REGISTRY: MarketRecord[] = [
  {
    symbol: "NVDA",
    referenceCoverage: "24_7",
    name: "NVIDIA",
    status: "ACTIVE",
    tier: "ELEVATED",
    simVol: 0.52,
    seedPrice: 225.01,
    priceDecimals: 2,
    feeds: {
      rth: "b1073854ed24cbc755dc527418f52b7d271f6cc967bbf8d8129112b18860a593",
      pre: "61c4ca5b9731a79e285a01e24432d57d89f0ecdd4cd7828196ca8992d5eafef6",
      post: "25719379353a508b1531945f3c466759d6efd866f52fbaeb3631decb70ba381f",
      xstock: "4244d07890e4610f46bbde67de8f43a4bf8b569eebe904f136b469f148503b7f",
      rr: "b675c4e9f46d94afa9174a7df09966b77a2950970bb50a77ec8ad4fcfd8266f4",
    },
  },
  {
    symbol: "TSLA",
    referenceCoverage: "24_7",
    name: "Tesla",
    status: "ACTIVE",
    tier: "ELEVATED",
    simVol: 0.62,
    seedPrice: 342.63,
    priceDecimals: 2,
    feeds: {
      rth: "16dad506d7db8da01c87581c87ca897a012a153557d4d578c3b9c9e1bc0632f1",
      pre: "42676a595d0099c381687124805c8bb22c75424dffcaa55e3dc6549854ebe20a",
      post: "2a797e196973b72447e0ab8e841d9f5706c37dc581fe66a0bd21bcd256cdb9b9",
      xstock: "47a156470288850a440df3a6ce85a55917b813a19bb5b31128a33a986566a362",
      rr: "997362625415627e9e3177f6c0d32f200d4a221ccadb3dddab80d6079d03ea24",
    },
  },
  {
    symbol: "AAPL",
    referenceCoverage: "24_7",
    name: "Apple",
    status: "ACTIVE",
    tier: "STANDARD",
    simVol: 0.3,
    seedPrice: 306.3,
    priceDecimals: 2,
    feeds: {
      rth: "49f6b65cb1de6b10eaf75e7c03ca029c306d0357e91b5311b175084a5ad55688",
      pre: "8c320e4cd87c6cef41513aead15db413cf9253211923fef6e87187a7f6688906",
      post: "5a207c4aa0114baecf852fcd9db9beb8ec715f2db48caa525dbd878fd416fb09",
      xstock: "978e6cc68a119ce066aa830017318563a9ed04ec3a0a6439010fc11296a58675",
      rr: "25babb83691a056fd65f879bfd7197eabd840aae741f69c87ccb31e204a979b2",
    },
  },
  {
    symbol: "MSFT",
    referenceCoverage: "SESSION_ONLY",
    name: "Microsoft",
    status: "ACTIVE",
    tier: "STANDARD",
    simVol: 0.28,
    seedPrice: 495.18,
    priceDecimals: 2,
    feeds: {
      rth: "d0ca23c1cc005e004ccf1db5bf76aeb6a49218f43dac3d4b275e92de12ded4d1",
      pre: "e8da97162840e7d6170094e0722900b1f2577dd1cc63cff10f91fc68a17eb2c9",
      post: "556b3e4dcc1c66448ba4054a0d9485545e3227ffc90a269f630620c5a38241ab",
    },
  },
  {
    symbol: "GOOGL",
    referenceCoverage: "24_7",
    name: "Alphabet",
    status: "ACTIVE",
    tier: "STANDARD",
    simVol: 0.32,
    seedPrice: 348.05,
    priceDecimals: 2,
    feeds: {
      rth: "5a48c03e9b9cb337801073ed9d166817473697efff0d138874e0f6a33d6d5aa6",
      pre: "43c3a42db1a663a22551d6c35d5bab823e86c1a05f27de3dd900e68952fce175",
      post: "88d0800b1649d98e21b8bf9c3f42ab548034d62874ad5d80e1c1b730566d7f61",
      xstock: "b911b0329028cd0283e4259c33809d62942bd2716a58084e5f31d64c00b5424e",
      rr: "d54f066daee8cfbee2ecbefc8faa351c7c38b2c2a7cd8b704af20875974e3c68",
    },
  },
  {
    symbol: "INTC",
    referenceCoverage: "SESSION_ONLY",
    name: "Intel",
    status: "ACTIVE",
    tier: "ELEVATED",
    simVol: 0.48,
    seedPrice: 102.52,
    priceDecimals: 2,
    feeds: {
      rth: "c1751e085ee292b8b3b9dd122a135614485a201c35dfc653553f0e28c1baf3ff",
      pre: "1286070fae36dc773774de6e51d490bb70c84e3c541766125677ae5f8795dcb9",
      post: "c13d72c7cc29fc43ee51ff322803aaffd04611756e4e1a6ea03ed8d97d5602a3",
    },
  },
  {
    symbol: "HOOD",
    referenceCoverage: "24_7",
    name: "Robinhood",
    status: "ACTIVE",
    tier: "HIGH",
    simVol: 0.75,
    seedPrice: 95.75,
    priceDecimals: 2,
    feeds: {
      rth: "306736a4035846ba15a3496eed57225b64cc19230a50d14f3ed20fd7219b7849",
      pre: "52ecf79ab14d988ca24fbd282a7cb91d41d36cb76aa3c9075a3eabce9ff63e2f",
      post: "d2cecc2b72dc91fcc71750fbdb811b4ff04eff36e26a6ae6628dbeaed01e6d62",
      xstock: "dd49a9ac6df5cbfa9d8fc6371f7ae927a74d5c6763c1c01b4220d70314c647f9",
      rr: "d88c382daa11f3a377796bc3f9318e7fbffd69c5bbceb5e58548670a7ad23e7f",
    },
  },
  {
    symbol: "MSTR",
    referenceCoverage: "24_7",
    name: "Strategy",
    status: "ACTIVE",
    tier: "HIGH",
    simVol: 0.95,
    seedPrice: 94.16,
    priceDecimals: 2,
    feeds: {
      rth: "e1e80251e5f5184f2195008382538e847fafc36f751896889dd3d1b1f6111f09",
      pre: "1a11eb21c271f3127e4c9ec8a0e9b1042dc088ccba7a94a1a7d1aa37599a00f6",
      post: "d8b856d7e17c467877d2d947f27b832db0d65b362ddb6f728797d46b0a8b54c0",
      xstock: "53f95ba4e23ed15ea56083e2ee9a5eec48055d6f59033d4bb95f1ca2a2349c28",
      rr: "342df7ea9b8db28630933d55d0c9c1119525eb5be58d499ecc4e88faf061083a",
    },
  },
  {
    symbol: "CRCL",
    referenceCoverage: "24_7",
    name: "Circle",
    status: "ACTIVE",
    tier: "HIGH",
    simVol: 0.85,
    seedPrice: 71.24,
    priceDecimals: 2,
    feeds: {
      rth: "92b8527aabe59ea2b12230f7b532769b133ffb118dfbd48ff676f14b273f1365",
      pre: "b6ce1644a22bb348f89a81696141c1caaca5e7ea83de289a44fba1a9897ca2d6",
      post: "9bdba52fbb3d588d573928b1e781c6441e446a83c011fed92d8362c5b309ce02",
      xstock: "c13184461c0c80d98ffcd89be627c2220b94a96c7c67f0c4b16bc12fd3b17758",
      rr: "381f301f3aabddfa8605be298e704bf7c40738a5f7aeb07dd0b023f993ce7638",
    },
  },
];

const bySymbol = new Map(REGISTRY.map((m) => [m.symbol, m]));

// Config lies must fail the boot, not surface as silent weekend behavior:
// declared coverage has to match the actual feed wiring.
for (const m of REGISTRY) {
  const has247 = Boolean(m.feeds.xstock);
  if (m.referenceCoverage === "24_7" && !has247) {
    throw new Error(
      `registry: ${m.symbol} declares 24_7 coverage but has no xstock feed`,
    );
  }
  if (m.referenceCoverage === "SESSION_ONLY" && has247) {
    throw new Error(
      `registry: ${m.symbol} declares SESSION_ONLY coverage but wires an xstock feed`,
    );
  }
}

export function getMarket(symbol: string): MarketRecord | undefined {
  return bySymbol.get(symbol);
}

/** Every market the engine runs (ACTIVE + SHADOW). */
export function engineMarkets(): MarketRecord[] {
  return REGISTRY.filter((m) => m.status === "ACTIVE" || m.status === "SHADOW");
}

/** Markets exposed as tradeable to the app. */
export function listedMarkets(): MarketRecord[] {
  return REGISTRY.filter((m) => m.status === "ACTIVE");
}

export function isTradeable(symbol: string): boolean {
  return getMarket(symbol)?.status === "ACTIVE";
}

export const ENGINE_SYMBOLS: string[] = engineMarkets().map((m) => m.symbol);

// ---------- risk tiers ----------

const TIER_CAPS: Record<RiskTier, Record<Regime, number>> = {
  STANDARD: { LIVE: 25, AFTER_HOURS: 12, WEEKEND: 6, HALTED: 1 },
  ELEVATED: { LIVE: 20, AFTER_HOURS: 10, WEEKEND: 5, HALTED: 1 },
  HIGH: { LIVE: 15, AFTER_HOURS: 8, WEEKEND: 4, HALTED: 1 },
};

const REGIME_REASON: Record<Regime, string> = {
  LIVE: "US cash session, listed-market reference publishing",
  AFTER_HOURS: "US extended hours, thinner session reference",
  WEEKEND: "Weekend, cash session closed, caps at their floor",
  HALTED: "Market halted, close-only mode",
};

export function capFor(regime: Regime, symbol: string): { maxLeverage: number; reason: string } {
  const tier = getMarket(symbol)?.tier ?? "HIGH";
  return { maxLeverage: TIER_CAPS[tier][regime], reason: REGIME_REASON[regime] };
}
