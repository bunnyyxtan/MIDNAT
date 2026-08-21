import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Check, Info, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { useLocation } from "wouter";
import {
  getListMarketsQueryKey,
  type Market,
} from "@midnat/api-client-react";
import { e6ToUsd, fundingRateFractionPerHour } from "@midnat/protocol-math";
import {
  maxCollateralForCapacityE6,
  openIntent,
  placeOrderIntent,
  pretradeOpen,
  pretradePlaceOrder,
  readPositions,
  readLimitOrders,
  STATUS_OPEN,
  ORDER_RESTING,
  type ChainLimitOrder,
  type ChainPosition,
  type WriteIntent,
} from "@midnat/protocol-client";
import {
  reasonLabel,
  useAssetIntegrity,
  verdictFor,
} from "@/components/intelligence/integrity";
import { OrderIntelligenceCard } from "@/components/order-intelligence";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Slider } from "@/components/ui/slider";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { protocolPublicClient, type Address } from "@/lib/chain/clients";
import {
  acceptDecimalEdit,
  formatE6Input,
  parsePositiveE6,
} from "@/lib/decimal-input";
import {
  chainKeys,
  globalRulesFrom,
  useAccountChain,
  useExecutionQuote,
  useMarketChain,
  useProtocolChain,
} from "@/lib/chain/queries";
import { useProtocolWrite } from "@/lib/chain/write";
import {
  estLiqPrice,
  fmtPct,
  fmtPnl,
  fmtPrice,
  fmtUsd,
  fmtUsdCompact,
  liqBarToneClass,
  liqDistToneClass,
  liqPriceToneClass,
  liqTone,
  signCls,
} from "@/lib/format";
import { canSeedFromMark, markSeed } from "@/lib/limit-draft";
import { expiryTimestamp, GTC, limitPriceToE8 } from "@/lib/limit-order";

/**
 * The expiry chips, each carrying the sentence that explains it.
 *
 * "GTC" is trading jargon a first time trader has no way to decode, and the
 * chip row gave no clue that it meant the order simply never expires. The chip
 * says Forever and the note below spells out the consequence.
 *
 * The timed notes are careful about one thing the contract does not do: passing
 * the deadline only stops the order filling. `expireLimitOrder` still has to be
 * sent by someone before `_retireOrder` releases the reservation, and until
 * that lands the order is still ORDER_RESTING, which is also why the owner can
 * still cancel it. Promising automatic release would be a claim the protocol
 * does not make.
 *
 * `id` is pinned rather than derived from the label so the test ids survive
 * any future rewording of the visible text.
 */
const EXPIRY_OPTIONS: ReadonlyArray<{
  readonly id: string;
  readonly label: string;
  readonly value: number;
  readonly note: string;
}> = [
  {
    id: "gtc",
    label: "Forever",
    value: GTC,
    note: "Forever means the order rests until it fills or you cancel it. It never expires on its own.",
  },
  {
    id: "1h",
    label: "1h",
    value: 3600,
    note: "The order rests for 1 hour. After that it can no longer fill. The reserved collateral is released once the expired order is cleared on chain, or as soon as you cancel it.",
  },
  {
    id: "1d",
    label: "1d",
    value: 86400,
    note: "The order rests for 1 day. After that it can no longer fill. The reserved collateral is released once the expired order is cleared on chain, or as soon as you cancel it.",
  },
  {
    id: "1w",
    label: "1w",
    value: 604800,
    note: "The order rests for 1 week. After that it can no longer fill. The reserved collateral is released once the expired order is cleared on chain, or as soon as you cancel it.",
  },
];

const expiryNoteFor = (seconds: number): string | null =>
  EXPIRY_OPTIONS.find((o) => o.value === seconds)?.note ?? null;
import { useSession } from "@/lib/session";
import { NETWORK } from "@/lib/wallet/chain";
import type {
  TicketDraft,
  TicketOrderType,
  TicketSide,
} from "@/lib/ticket-draft";
import { useWindowClass } from "@/lib/use-window-class";
import { cn } from "@/lib/utils";
import { TradingAccountDialog } from "@/components/trading-account-dialog";

const PANEL_PRESETS = [1, 2, 5, 10];
/** Sheet quick chips are thumb stakes (DESIGN-MOBILE.md §4 Trade Sheet). */
const SHEET_PRESETS = [1, 2, 5, 10];

type TicketPhase = "edit" | "review" | "done" | "unknown";
/** What the success panel prints: the CHAIN's record of the position. */
interface DoneResult {
  readonly id: bigint;
  readonly side: TicketSide;
  readonly symbol: string;
  readonly entryPrice: number;
  readonly collateralUsd: number;
  readonly leverage: number;
}

/** Slippage tolerance on the contract's own quoted execution price. */
const SLIPPAGE_BPS = 50n;
/** Seconds a signed order stays valid on chain. */
const DEADLINE_SEC = 300;

const fromE6 = e6ToUsd;
const fromE8 = (v: bigint): number => Number(v) / 1e8;

function doneFromChain(position: ChainPosition): DoneResult {
  const collateralUsd = fromE6(position.collateralE6);
  return {
    id: position.id,
    side: position.isLong ? "LONG" : "SHORT",
    symbol: position.symbol,
    entryPrice: fromE8(position.entryPriceE8),
    collateralUsd,
    leverage: collateralUsd > 0 ? fromE6(position.sizeE6) / collateralUsd : 0,
  };
}

function doneFromOrder(order: any): DoneResult {
  const collateralUsd = fromE6(order.collateralE6);
  return {
    id: order.id,
    side: order.isLong ? "LONG" : "SHORT",
    symbol: order.symbol,
    entryPrice: fromE8(order.limitPriceE8),
    collateralUsd,
    leverage: collateralUsd > 0 ? fromE6(order.sizeE6) / collateralUsd : 0,
  };
}

interface OrderTicketProps {
  market: Market;
  /** Engine's one-line reason for the current leverage cap. */
  capReason?: string;
  /** Draft state is hoisted (DESIGN-MOBILE.md §7): survives sheet dismissal. */
  draft: TicketDraft;
  setDraft: Dispatch<SetStateAction<TicketDraft>>;
  /** panel: desktop aside. sheet: mobile drawer with a pinned CTA footer. */
  layout?: "panel" | "sheet";
  /** Called after the engine confirms (used to dismiss the mobile sheet). */
  onSubmitSuccess?: () => void;
  /**
   * direct: the CTA submits immediately (desktop panel).
   * review: two-phase Review -> Confirm with the result shown in-sheet
   * (mobile law, DESIGN-MOBILE.md V2 §14: the first tap never executes).
   */
  flow?: "direct" | "review";
  /**
   * Sheet-owned close that consumes the sheet's history entry first and
   * runs the callback after -- required when the success panel navigates.
   */
  onRequestClose?: (after?: () => void) => void;
}

/**
 * Order ticket (DESIGN.md §8/§9). No optimistic UI: the CTA locks while the
 * engine decides, the positions table is the record, the toast is the echo.
 *
 * Market orders execute against the 24/7 mark with a tolerance around the
 * contract's own quote: they open or they revert, in one transaction.
 *
 * Limit orders rest. `placeLimitOrder` reserves the collateral and the open
 * fee, stores the bound, and leaves the order in the clearing house until
 * someone calls `executeLimitOrder`, which re-tests capacity, oracle freshness
 * and the execution price at fill time. Placement therefore checks fewer
 * things than opening does, which is why the two paths mirror two different
 * contract functions here rather than sharing one: gating placement on the
 * open-time checks would refuse an order the chain would happily park.
 */
export function OrderTicket({
  market,
  capReason,
  draft,
  setDraft,
  layout = "panel",
  onSubmitSuccess,
  flow = "direct",
  onRequestClose,
}: OrderTicketProps) {
  const { address, wrongNetwork, requestConnect, switchNetwork } = useSession();
  const [, navigate] = useLocation();
  const qc = useQueryClient();
  const wc = useWindowClass();
  // Touch sizing applies in the sheet and on MEDIUM windows, which inherit
  // compact ticket ergonomics (DESIGN-MOBILE.md §5.10). Preset VALUES stay
  // per surface: thumb stakes in the sheet, desk stakes in the panel.
  const big = layout === "sheet" || wc === "medium";
  const presets = layout === "sheet" ? SHEET_PRESETS : PANEL_PRESETS;

  const { orderType, side, collateralStr, limitStr, leverage, expirySeconds } =
    draft;
  const setOrderType = (v: TicketOrderType) =>
    setDraft((d) => ({ ...d, orderType: v }));
  const setSide = (v: TicketSide) => setDraft((d) => ({ ...d, side: v }));
  const setCollateralStr = (v: string) =>
    setDraft((d) => ({ ...d, collateralStr: v }));
  const setLimitStr = (v: string) => setDraft((d) => ({ ...d, limitStr: v }));
  const setLeverage = (v: number) => setDraft((d) => ({ ...d, leverage: v }));
  const setExpiry = (v: number) =>
    setDraft((d) => ({ ...d, expirySeconds: v }));

  const [inlineError, setInlineError] = useState<string | null>(null);
  const [fundDialogOpen, setFundDialogOpen] = useState(false);
  // Two-phase state (review flow only). doneResult holds the ENGINE's echo
  // -- the success panel prints the record, never the draft.
  const [phase, setPhase] = useState<TicketPhase>("edit");
  const [doneResult, setDoneResult] = useState<DoneResult | null>(null);
  const submitTsRef = useRef(0);
  // Immutable fingerprint of the submitted payload, captured at submit time
  // (never read from the live draft: closures could see edited values).
  const submitFpRef = useRef<{
    symbol: string;
    side: TicketSide;
    leverage: number;
    collateral: number;
    limit: number;
  } | null>(null);
  const prevPosIdsRef = useRef<Set<number> | null>(null);
  const prevOrdIdsRef = useRef<Set<number> | null>(null);
  const aliveRef = useRef(true);
  useEffect(
    () => () => {
      aliveRef.current = false;
    },
    [],
  );
  const requestClose =
    onRequestClose ??
    ((after?: () => void) => {
      onSubmitSuccess?.();
      after?.();
    });

  // The contract's own per-market ceiling. The engine's breathing cap is a
  // product policy on top of it: the ticket takes whichever is lower, so the
  // slider can never offer leverage the protocol would refuse.
  const marketQ = useMarketChain(market.symbol);
  const chainMaxLev = marketQ.data
    ? Math.max(1, Math.floor(marketQ.data.rules.maxLeverageX))
    : null;
  const capNow = Math.min(
    Math.max(1, Math.floor(market.maxLeverage)),
    chainMaxLev ?? Number.POSITIVE_INFINITY,
  );
  // One cap for both order types. The live-session ceiling belonged to orders
  // that rested until caps breathed back up; a limit order on this venue
  // executes in the same block it is signed, so it answers to the cap that is
  // in force at that moment exactly as a market order does.
  const maxLev = capNow;

  useEffect(() => {
    setDraft((d) => (d.leverage > maxLev ? { ...d, leverage: maxLev } : d));
  }, [maxLev, setDraft]);

  // One coordinated transition per market switch: the draft records which
  // symbol it was written for, and a mismatch rebases the limit price on the
  // new market's mark in the same update (a parked price from another symbol
  // is meaningless). Within one symbol the prefill only ever fills an empty
  // field, so the trader owns their edits and drafts survive sheet dismissal
  // and rotation. Runs on mount too, covering tickets that were unmounted
  // (closed sheet) while the symbol changed.
  useEffect(() => {
    setDraft((d) => {
      if (d.symbol !== market.symbol) {
        return {
          ...d,
          symbol: market.symbol,
          // An unreadable mark seeds nothing. "0.00" here is not a blank field,
          // it is a wrong price the trader could submit.
          limitStr: d.orderType === "LIMIT" ? markSeed(market.markPrice) : "",
        };
      }
      if (d.orderType === "LIMIT" && d.limitStr === "") {
        const seeded = markSeed(market.markPrice);
        return seeded === "" ? d : { ...d, limitStr: seeded };
      }
      return d;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderType, market.symbol, setDraft]);

  /**
   * Protocol money never passes through a JavaScript number. The field may
   * temporarily contain a partial or over-precise edit, but only an exact E6
   * amount can reach pre-trade checks or a wallet intent.
   */
  const parsedCollateralE6 = useMemo(
    () => parsePositiveE6(collateralStr),
    [collateralStr],
  );
  const collateralE6 = parsedCollateralE6 ?? 0n;
  const collateral =
    parsedCollateralE6 === null ? 0 : fromE6(parsedCollateralE6);

  const limit = useMemo(() => {
    const v = Number.parseFloat(limitStr);
    return Number.isFinite(v) ? v : 0;
  }, [limitStr]);
  /**
   * The bound that travels to the contract, scaled from the digits the trader
   * typed. Null when the field holds something the venue cannot price, which
   * is a refusal rather than a zero: a bound of zero is a long that fills at
   * any price and a short that fills at none.
   */
  const limitE8 = useMemo(
    () => (orderType === "LIMIT" ? limitPriceToE8(limitStr) : null),
    [orderType, limitStr],
  );

  /**
   * The limit as a number, scaled back down from the exact bound rather than
   * parsed a second time from the field. Every estimate beside the order is
   * priced off this, so the price the ticket shows and the price the contract
   * is given are the same value read two ways, and a field the bound refuses
   * estimates nothing instead of estimating something submittable.
   */
  const limitPx = limitE8 === null ? null : fromE8(limitE8);
  const entryPx = orderType === "LIMIT" ? limitPx : market.markPrice;
  const sizeE6 =
    Number.isInteger(leverage) && leverage >= 1
      ? collateralE6 * BigInt(leverage)
      : 0n;
  const sizeUsd = fromE6(sizeE6);
  const isLong = side === "LONG";

  /* ---------------------------------------------------------------- */
  /* Chain state. The deployed protocol decides what this ticket can   */
  /* do; the engine is not consulted for any of it.                    */
  /* ---------------------------------------------------------------- */
  const protocolQ = useProtocolChain();
  const accountQ = useAccountChain(address);
  const quoteQ = useExecutionQuote({
    symbol: market.symbol,
    isLong,
    increase: true,
    sizeE6,
  });
  const chainReady = !!protocolQ.data && !!marketQ.data && !!accountQ.data;
  /** Whichever chain read failed first, for the honest restricted state. */
  const chainError = protocolQ.error ?? marketQ.error ?? accountQ.error ?? null;

  /**
   * The contract's own refusal, mirrored, for whichever call this ticket
   * would actually send.
   *
   * The two calls do not share a gate. openPosition tests capacity, oracle
   * confidence and oracle age because it settles now; placeLimitOrder skips
   * all three because it settles later, and every one of them is re-tested at
   * fill time. Running the open mirror against a resting order would refuse
   * placements the chain accepts, most obviously on an empty vault, where
   * capacity is zero and queueing an order is the only thing a trader can do.
   */
  const pretrade = useMemo(() => {
    if (!protocolQ.data || !marketQ.data) return null;
    if (collateralE6 <= 0n || sizeE6 <= 0n) return null;
    // Disconnected, the wallet's funds are unknown, so the mirror is run
    // against funds that cannot bind. Market rules, oracle freshness and
    // capacity still answer truthfully, which is what a trader sizing an
    // order before connecting needs to see.
    const funds = accountQ.data?.funds ?? {
      availableE6: collateralE6 + sizeE6,
      walletE6: collateralE6 + sizeE6,
      allowanceE6: collateralE6 + sizeE6,
      gasWei: 10n ** 18n,
    };
    const common = {
      symbol: market.symbol,
      global: globalRulesFrom(protocolQ.data),
      market: marketQ.data.rules,
      oi: marketQ.data.oi,
      funds,
      nowSec: Math.floor(Date.now() / 1000),
    };
    if (orderType === "LIMIT") {
      return pretradePlaceOrder({
        ...common,
        intent: {
          isLong,
          collateralE6,
          sizeE6,
          // A field the bound refuses reaches the mirror as zero, which is
          // the contract's own ZeroPrice, so the reason shown is the reason
          // the chain would give.
          limitPriceE8: limitE8 ?? 0n,
          // The mirror checks BadExpiry against the chain's clock, so it is
          // handed the same absolute stamp the transaction will carry, built
          // from the chosen lifetime rather than stored as one. The mirror
          // takes a unix second as a number; the transaction takes the same
          // second as a bigint.
          expiry: Number(expiryTimestamp(expirySeconds, Date.now() / 1000)),
        },
      });
    }
    return pretradeOpen({
      ...common,
      intent: { isLong, collateralE6, sizeE6 },
      anchor: marketQ.data.anchor,
    });
  }, [
    protocolQ.data,
    marketQ.data,
    accountQ.data,
    market.symbol,
    orderType,
    isLong,
    collateralE6,
    sizeE6,
    limitE8,
    expirySeconds,
  ]);
  /**
   * Signed daily carry at the rate the clearing house is actually charging,
   * not the engine's own rate: this line is a claim about money the contract
   * will move. null while the chain read is missing, because a carry estimate
   * with no rate behind it is a guess.
   */
  const funding24hUsd =
    marketQ.data === undefined || marketQ.data === null
      ? null
      : Math.round(
          sizeUsd *
            fundingRateFractionPerHour(marketQ.data.fundingRateMilliBpsPerHour) *
            24 *
            (side === "LONG" ? -1 : 1) *
            100,
        ) / 100;
  // Execution price comes from the contract's own quoteExec view: market
  // orders cross the vault's spread and size impact, and the only honest
  // estimate is the one the contract itself would compute. Nothing here
  // re-derives spread or impact in TypeScript.
  const preview = useMemo(() => {
    if (!quoteQ.data) return null;
    const mark = fromE8(quoteQ.data.markE8);
    const estExecution = fromE8(quoteQ.data.execE8);
    // Crossing cost measured from the contract's own two numbers. The base
    // spread is a market parameter; whatever remains is size impact.
    const totalCostBps =
      mark > 0 ? (Math.abs(estExecution - mark) / mark) * 10_000 : 0;
    const baseSpreadBps = marketQ.data?.rules.baseSpreadBps ?? null;
    return {
      mark,
      estExecution,
      totalCostBps,
      baseSpreadBps,
      impactBps:
        baseSpreadBps === null
          ? null
          : Math.max(0, totalCostBps - baseSpreadBps),
    };
  }, [orderType, quoteQ.data, marketQ.data]);
  /** Entry/liq estimates price off the execution preview when available. */
  const entryBasis =
    orderType === "MARKET" && preview ? preview.estExecution : entryPx;
  const estLiq =
    collateral > 0 && entryBasis !== null
      ? estLiqPrice({
          entry: entryBasis,
          side,
          leverage,
          collateralUsd: collateral,
          maintenanceMarginBps: market.maintenanceMarginBps,
        })
      : null;
  const liqDistancePct =
    estLiq !== null && entryBasis !== null
      ? (Math.abs(entryBasis - estLiq) / entryBasis) * 100
      : null;
  // Pre-trade there is no contract state to defer to, only the distance the
  // estimate implies. Same law as the open-position surfaces: a threshold the
  // whole margin has to be spent to reach is not a warning.
  const estTone = liqTone(liqDistancePct, null);

  /**
   * The integrity officer's standing verdict on this market's truth layer.
   *
   * It never blocks an order on its own: blocking belongs to the contract and
   * to the deterministic risk policy, both of which are already mirrored
   * above. What it adds is the part a trader cannot see from price alone --
   * that the reference behind this mark is degraded, or the redemption feed
   * has drifted, or the publication path has stalled -- before the money goes
   * in rather than after.
   */
  const integrityQ = useAssetIntegrity();
  const integrity = verdictFor(integrityQ.data, market.symbol);
  const integrityWarn =
    integrity && integrity.severity !== "CLEAR" ? integrity : undefined;

  const halted = market.state === "HALTED";
  /**
   * The LIVE clearing house is the honest source for whether this release is
   * open, read at the pinned block via useProtocolChain -- never the
   * deploy-time manifest, which can be stale once launch is activated on chain.
   * While the chain says launch is disabled the clearing house reverts
   * LaunchLocked() on openPosition and placeLimitOrder, so the ticket refuses
   * new exposure up front and never sends the trader to the wallet. Closing
   * stays available: it is not launch-gated.
   *
   * launchLocked is asserted only when the chain actually reports launch off.
   * When the read has not landed the state is loading, and when it errors the
   * state is unavailable -- both distinct from locked below, so the product
   * never describes an unknown launch state as intentionally held.
   */
  const launchLocked = protocolQ.data?.launchEnabled === false;
  /** V2 risk policy: reference stale/unavailable or a wide transition gap
      pauses ALL new exposure (opens and order placement, server-enforced). */
  const refBlocked = !market.canOpen;
  /**
   * Validity is the contract's answer, mirrored. Nothing is enabled on the
   * strength of engine state, and an unreadable chain disables the CTA
   * rather than guessing.
   *
   * The execution quote is required for a market order and only for one: it
   * is what the slippage bound is derived from, so without it there is no
   * bound to sign. placeLimitOrder takes the trader's own bound and is never
   * priced here, so gating placement on the quote would invent a dependency
   * the call does not have.
   */
  const requiresTradingAccountFunding =
    (pretrade?.limits.depositNeededE6 ?? 0n) > 0n;
  const valid =
    !launchLocked &&
    collateral > 0 &&
    leverage >= 1 &&
    chainReady &&
    pretrade !== null &&
    pretrade.ok &&
    !requiresTradingAccountFunding &&
    (orderType === "LIMIT" ? limitE8 !== null : !!quoteQ.data);
  /**
   * Typed dust: a positive number in the field that is zero in the venue's E6
   * precision. The pre-trade mirror cannot answer for a draft with no size, so
   * it returns null -- and null is not a refusal, it is silence. Without this
   * the trader sees a ticket that estimates nothing, refuses nothing and
   * explains nothing. The floor quoted is the clearing house's own minimum,
   * read from the chain; if that read has not landed, the reason says only
   * what it can prove.
   *
   * It yields to market state, because the contract does: `openPosition`
   * rejects a halted or open-blocked market before it ever looks at a size.
   * Telling a trader their amount is too small on a halted market would be a
   * true sentence that sends them to fix the wrong thing.
   */
  const collateralReason: string | null =
    collateralStr.trim() === "" || parsedCollateralE6 !== null
      ? null
      : /\.\d{7,}$/.test(collateralStr.trim())
        ? "Enter margin with up to six decimals. MIDNAT will not round or truncate what you type."
        : "Enter a margin amount greater than zero.";
  /**
   * The executable price, as a number, for the sentences that quote it. Null
   * until the contract's quote lands, and a sentence that would have to name
   * it goes unsaid rather than guessing.
   */
  const execPrice = quoteQ.data ? fromE8(quoteQ.data.execE8) : null;
  /**
   * Why a limit cannot be sent.
   *
   * Only the one condition the mirror cannot speak for: a price field the
   * bound refuses is a typing problem, and saying "the clearing house refuses
   * a zero bound" would send the trader to read the protocol instead of their
   * own keyboard. Every other refusal comes from the placement mirror.
   */
  const limitReason: string | null =
    orderType === "LIMIT" && limitE8 === null
      ? "Enter a limit price. Up to eight decimals, digits only."
      : null;
  /** The first reason the contract would refuse, in the contract's order. */
  const blockingReason: string | null = collateralReason
    ? collateralReason
    : limitReason
      ? limitReason
      : chainError
        ? "Protocol state is unreadable right now, so new positions are unavailable. Nothing is estimated while the chain is unreachable."
        : (pretrade?.blocking?.message ?? null);

  const capacityBlockingCode = pretrade?.blocking?.code;
  const marketCapacityBlocked =
    orderType === "MARKET" &&
    (capacityBlockingCode === "CAPACITY_GLOBAL" ||
      capacityBlockingCode === "CAPACITY_MARKET" ||
      capacityBlockingCode === "CAPACITY_SIDE");
  const limitQueuesForCapacity =
    orderType === "LIMIT" &&
    pretrade?.ok === true &&
    sizeE6 > pretrade.limits.capacityRemainingE6;
  const capacityConstrained = marketCapacityBlocked || limitQueuesForCapacity;
  const capacityCollateralE6 = pretrade
    ? maxCollateralForCapacityE6(
        pretrade.limits.capacityRemainingE6,
        leverage,
      )
    : 0n;
  const capacityNotionalE6 = capacityCollateralE6 * BigInt(leverage);
  const canReduceToCapacity =
    capacityConstrained &&
    pretrade !== null &&
    capacityCollateralE6 >= pretrade.limits.minCollateralE6 &&
    capacityNotionalE6 >= pretrade.limits.minSizeE6;
  const canFundForOrder =
    requiresTradingAccountFunding &&
    pretrade?.ok === true &&
    !launchLocked &&
    !chainError;

  /** Near the cap the dial warns: gradient and thumb shift to amber. */
  const nearCap = maxLev > 1 && leverage / maxLev >= 0.8;

  // A market can lose canOpen mid-review; snap back to the edit phase so
  // the blocking notice is visible instead of a doomed Confirm.
  useEffect(() => {
    if (phase === "review" && !valid) setPhase("edit");
  }, [phase, valid]);

  const write = useProtocolWrite();
  const pending = write.running;
  /** Wallet steps the trader will be asked to sign, for the review copy. */
  const stepPlan = useMemo(() => {
    if (!pretrade) return [] as string[];
    return [orderType === "LIMIT" ? "Place order" : "Open position"];
  }, [pretrade, orderType]);

  /**
   * A submitted transaction whose outcome could not be observed is UNKNOWN,
   * never failed. The chain is the record: poll the trader's position ids
   * for one that did not exist before the submission. If none appears, say
   * exactly that and point at the explorer, rather than inventing either
   * outcome.
   */
  async function reconcileUnknown(beforePos: Set<string>, beforeOrd: Set<string>) {
    setPhase("unknown");
    setInlineError(null);
    const addr = address;
    if (!addr) {
      setPhase("edit");
      setInlineError(
        "Transaction status unknown. Check your wallet activity before retrying, so the same order is not placed twice.",
      );
      return;
    }
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await new Promise((r) => setTimeout(r, 2500));
      if (!aliveRef.current) return;
      try {
        if (orderType === "LIMIT") {
          const rows = await readLimitOrders(protocolPublicClient(), addr as Address);
          if (!aliveRef.current) return;
          const found = rows.find(
            (o) =>
              !beforeOrd.has(o.id.toString()) &&
              o.symbol === market.symbol &&
              o.status === ORDER_RESTING,
          );
          if (found) {
            void qc.invalidateQueries({ queryKey: chainKeys.all });
            setDoneResult(doneFromOrder(found));
            setPhase("done");
            return;
          }
        } else {
          const rows = await readPositions(
            protocolPublicClient(),
            addr as Address,
          );
          if (!aliveRef.current) return;
          const found = rows.find(
            (p) =>
              !beforePos.has(p.id.toString()) &&
              p.symbol === market.symbol &&
              p.status === STATUS_OPEN,
          );
          if (found) {
            void qc.invalidateQueries({ queryKey: chainKeys.all });
            setDoneResult(doneFromChain(found));
            setPhase("done");
            return;
          }
        }
      } catch {
        // RPC still unreachable; look again.
      }
    }
    if (!aliveRef.current) return;
    setPhase("edit");
    setInlineError(
      "Transaction status unknown. It was submitted but the network has not reported an outcome, and no new record has appeared yet. Check your wallet activity before retrying.",
    );
  }

  async function submit() {
    // The quote is a market-path dependency only: it is where the slippage
    // bound comes from. A limit order carries the trader's own bound.
    if (!address || pending || !pretrade) return;
    if (pretrade.limits.depositNeededE6 > 0n) {
      setFundDialogOpen(true);
      return;
    }
    if (!valid) return;
    if (orderType === "MARKET" && !quoteQ.data) return;
    setInlineError(null);
    submitTsRef.current = Math.floor(Date.now() / 1000);
    submitFpRef.current = {
      symbol: market.symbol,
      side,
      leverage,
      collateral,
      // The bound that was actually signed, not the field re-parsed.
      limit: limitPx ?? 0,
    };

    // Position ids that existed BEFORE signing, so an unobserved outcome can
    // be reconciled against what is genuinely new.
    const knownPos = new Set(
      (
        qc.getQueryData<ChainPosition[]>(chainKeys.positions(address)) ?? []
      ).map((p) => p.id.toString()),
    );
    const knownOrd = new Set(
      (
        qc.getQueryData<ChainLimitOrder[]>(chainKeys.orders(address)) ?? []
      ).map((o) => o.id.toString()),
    );

    const intents: WriteIntent[] = [];
    if (orderType === "LIMIT" && limitE8 !== null) {
      intents.push(
        placeOrderIntent({
          symbol: market.symbol,
          isLong,
          collateralE6,
          sizeE6,
          limitPriceE8: limitE8,
          // Built here, at the last moment before signing, so the order rests
          // for the lifetime the trader picked measured from now.
          expiry: expiryTimestamp(expirySeconds, Date.now() / 1000),
        }),
      );
    } else {
      // Worst acceptable execution: an upper bound for a long, a lower bound
      // for a short, exactly as the contract compares it.
      //
      // A market order derives that bound from the contract's own quote plus
      // a tolerance, because the trader asked for the market and the quote
      // can move between the read and the block. The guard above proves the
      // quote landed before this branch can run.
      if (!quoteQ.data) return;
      const execE8 = quoteQ.data.execE8;
      const priceBoundE8 = isLong
        ? (execE8 * (10_000n + SLIPPAGE_BPS)) / 10_000n
        : (execE8 * (10_000n - SLIPPAGE_BPS)) / 10_000n;
      intents.push(
        openIntent({
          symbol: market.symbol,
          isLong,
          collateralE6,
          sizeE6,
          priceBoundE8,
          deadline: BigInt(Math.floor(Date.now() / 1000) + DEADLINE_SEC),
        }),
      );
    }

    const result = await write.run(intents, { actionLabel: ctaLabel });
    if (!aliveRef.current) return;
    // The acknowledgement screen was raised instead: nothing was prepared and
    // nothing was signed, so the ticket says nothing. An error here would be
    // an invented failure.
    if (result.blocked) return;
    void qc.invalidateQueries({ queryKey: getListMarketsQueryKey() });

    if (result.unknown) {
      void reconcileUnknown(knownPos, knownOrd);
      return;
    }
    if (!result.ok) {
      const why = result.error
        ? `${result.error.title}. ${result.error.message}`
        : "The transaction was not completed.";
      setInlineError(why);
      if (flow !== "review")
        toast.error("Order not placed", { description: why });
      return;
    }

    // Confirmed on chain: read the position or order the contract actually created.
    let openedRecord: DoneResult | null = null;
    try {
      if (orderType === "LIMIT") {
        const rows = await readLimitOrders(protocolPublicClient(), address as Address);
        const found =
          rows.find((o) => !knownOrd.has(o.id.toString()) && o.status === ORDER_RESTING) ??
          rows.find((o) => o.status === ORDER_RESTING && o.symbol === market.symbol) ??
          null;
        if (found) openedRecord = doneFromOrder(found);
      } else {
        const rows = await readPositions(protocolPublicClient(), address as Address);
        const found =
          rows.find((p) => !knownPos.has(p.id.toString()) && p.status === STATUS_OPEN) ??
          rows.find((p) => p.status === STATUS_OPEN && p.symbol === market.symbol) ??
          null;
        if (found) openedRecord = doneFromChain(found);
      }
    } catch {
      openedRecord = null;
    }
    if (!aliveRef.current) return;
    void qc.invalidateQueries({ queryKey: chainKeys.all });

    if (flow === "review") {
      if (openedRecord) {
        setDoneResult(openedRecord);
        setPhase("done");
      } else {
        // Confirmed, but the read has not caught up. Never print a made up
        // entry price: send the trader to the record instead.
        void reconcileUnknown(knownPos, knownOrd);
      }
      return;
    }
    onSubmitSuccess?.();
    const noun = orderType === "LIMIT" ? "order placed" : "opened";
    toast.success(`${sideWord} ${market.symbol} ${noun}`, {
      description: openedRecord ? (
        <span className="font-mono tabular-nums">
          {fmtUsd(openedRecord.collateralUsd)} {"\u00b7"} {orderType === "LIMIT" ? "limit" : "entry"}{" "}
          {fmtPrice(openedRecord.entryPrice)}
        </span>
      ) : (
        "Confirmed on chain."
      ),
      action: { label: "View", onClick: () => navigate("/positions?seg=orders") },
    });
  }

  const sideWord = side === "LONG" ? "Long" : "Short";
  const ctaLabel =
    orderType === "MARKET"
      ? `Open ${sideWord} ${market.symbol} ${leverage}x`
      : limitE8 === null
        ? "Enter a limit price"
        : `Limit ${sideWord} ${market.symbol} ${leverage}x`;
  /** While signing, name the exact step the wallet is on. */
  const pendingLabel = (() => {
    const step = write.steps[write.activeIndex];
    if (!step) return "Submitting\u2026";
    const name = stepPlan[write.activeIndex] ?? "Open position";
    if (step.phase === "PENDING") return `${name}: confirming\u2026`;
    return `${name}: sign in wallet\u2026`;
  })();

  const formControls = (
    <>
      {/* Order type: quiet tabs, market is the default path */}
      <div className="flex gap-1">
        {(["MARKET", "LIMIT"] as const).map((t) => (
          <button
            key={t}
            type="button"
            data-testid={`tab-order-${t.toLowerCase()}`}
            aria-pressed={orderType === t}
            onClick={() => setOrderType(t)}
            className={cn(
              "hover-elevate rounded font-medium transition-colors",
              big ? "h-11 px-4 text-[13px]" : "h-7 px-2.5 text-xs",
              orderType === t
                ? "bg-secondary text-foreground"
                : "text-muted-foreground",
            )}
          >
            {t === "MARKET" ? "Market" : "Limit"}
          </button>
        ))}
      </div>

      {/* Side selector: market colors, sliding thumb. Motion only on state
          change (DESIGN.md), 200ms, disabled under reduced motion. */}
      <div className="relative grid grid-cols-2 rounded-lg border bg-surface p-1">
        <span
          aria-hidden
          className={cn(
            "absolute bottom-1 left-1 top-1 w-[calc(50%-0.25rem)] rounded-md",
            "transition-[transform,background-color] duration-200 ease-out motion-reduce:transition-none",
            side === "LONG"
              ? "translate-x-0 bg-long shadow-[0_2px_12px_-2px_hsl(var(--long)/0.5)]"
              : "translate-x-full bg-short shadow-[0_2px_12px_-2px_hsl(var(--short)/0.5)]",
          )}
        />
        <button
          type="button"
          data-testid="button-side-long"
          aria-pressed={side === "LONG"}
          onClick={() => setSide("LONG")}
          className={cn(
            "relative z-10 rounded-md text-sm font-semibold transition-colors duration-200",
            big ? "h-11" : "h-8",
            side === "LONG"
              ? "text-long-foreground"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          Long
        </button>
        <button
          type="button"
          data-testid="button-side-short"
          aria-pressed={side === "SHORT"}
          onClick={() => setSide("SHORT")}
          className={cn(
            "relative z-10 rounded-md text-sm font-semibold transition-colors duration-200",
            big ? "h-11" : "h-8",
            side === "SHORT"
              ? "text-short-foreground"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          Short
        </button>
      </div>

      {/* Collateral */}
      <div className="space-y-2">
        <div className="flex items-baseline justify-between">
          <Label
            htmlFor="ticket-collateral"
            className="text-xs text-muted-foreground"
          >
            Margin (USD{'\u20ae'}0)
          </Label>
          {address && accountQ.data ? (
            <div className="flex items-center gap-2">
              <span
                className="font-mono text-[10px] tabular-nums text-muted-foreground"
                data-testid="text-ticket-balances"
              >
                {fmtUsdCompact(fromE6(accountQ.data.funds.availableE6))} trading
                {accountQ.data.reservedE6 > 0n ? ` · ${fmtUsdCompact(fromE6(accountQ.data.reservedE6))} reserved` : ""}
                {` · ${fmtUsdCompact(fromE6(accountQ.data.funds.walletE6))} wallet`}
              </span>
              <TradingAccountDialog
                open={fundDialogOpen}
                onOpenChange={setFundDialogOpen}
              >
                <button
                  type="button"
                  data-testid="button-ticket-manage-trading-account"
                  className="rounded border border-border/70 px-1.5 py-0.5 font-sans text-[9px] font-semibold uppercase tracking-[0.08em] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                >
                  Manage
                </button>
              </TradingAccountDialog>
            </div>
          ) : null}
        </div>
        <Input
          id="ticket-collateral"
          data-testid="input-collateral"
          inputMode="decimal"
          value={collateralStr}
          onChange={(e) =>
            setCollateralStr(acceptDecimalEdit(collateralStr, e.target.value))
          }
          className={cn(
            "font-mono tabular-nums",
            big ? "h-12 text-base" : "h-9 text-sm",
          )}
          placeholder="0.00"
        />
        <div className="flex gap-1.5">
          {presets.map((p) => (
            <button
              key={p}
              type="button"
              data-testid={`button-preset-${p}`}
              onClick={() => setCollateralStr(String(p))}
              className={cn(
                "hover-elevate flex-1 rounded-md border font-mono tabular-nums text-muted-foreground",
                big ? "h-11 text-xs" : "h-6 text-[11px]",
                collateral === p && "border-primary/40 text-foreground",
              )}
            >
              {p >= 1000 ? `${p / 1000}K` : p}
            </button>
          ))}
        </div>
      </div>

      {/* Limit price, only in limit mode */}
      {orderType === "LIMIT" ? (
        <>
        <div className="space-y-1.5">
          <div className="flex items-baseline justify-between">
            <Label
              htmlFor="ticket-limit"
              className="text-xs text-muted-foreground"
            >
              Limit price (USD)
            </Label>
            <button
              type="button"
              data-testid="button-limit-use-mark"
              // The label already reads "mark --" when the mark is unreadable.
              // Offering the action anyway would hand over a 0.00 the app never
              // read, so there is nothing to copy and the control says so.
              disabled={!canSeedFromMark(market.markPrice)}
              onClick={() => setLimitStr(markSeed(market.markPrice))}
              className={cn(
                "rounded px-1.5 font-mono tabular-nums text-muted-foreground",
                big ? "py-1.5 text-[11px]" : "py-0.5 text-[10px]",
                canSeedFromMark(market.markPrice)
                  ? "hover-elevate"
                  : "cursor-not-allowed opacity-60",
              )}
            >
              mark {fmtPrice(market.markPrice)}
            </button>
          </div>
          <Input
            id="ticket-limit"
            data-testid="input-limit-price"
            inputMode="decimal"
            value={limitStr}
            onChange={(e) =>
              setLimitStr(acceptDecimalEdit(limitStr, e.target.value))
            }
            className={cn(
              "font-mono tabular-nums",
              big ? "h-12 text-base" : "h-9 text-sm",
            )}
            placeholder="0.00"
          />
        </div>
        <div className="space-y-2">
          <Label className="text-xs text-muted-foreground">Expiry</Label>
          <div className="flex gap-1.5">
            {EXPIRY_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                data-testid={`button-expiry-${opt.id}`}
                onClick={() => setExpiry(opt.value)}
                className={cn(
                  "hover-elevate flex-1 rounded-md border font-sans text-muted-foreground transition-colors",
                  big ? "h-11 text-xs" : "h-6 text-[11px]",
                  expirySeconds === opt.value &&
                    "border-primary/40 bg-secondary text-foreground",
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>
          {expiryNoteFor(expirySeconds) ? (
            <p
              className="text-[11px] leading-snug text-muted-foreground"
              data-testid="text-expiry-note"
            >
              {expiryNoteFor(expirySeconds)}
            </p>
          ) : null}
        </div>
        </>
      ) : null}

      {/* Leverage */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <Label id="label-leverage" className="text-xs text-muted-foreground">
            Leverage
          </Label>
          <span className="flex items-center gap-1.5">
            <span
              data-testid="text-leverage"
              className="font-mono text-sm font-semibold tabular-nums"
            >
              {leverage}x
            </span>
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  data-testid="chip-max-leverage"
                  aria-label={`Maximum leverage ${maxLev}x. ${capReason ?? ""}`}
                  className={cn(
                    "inline-flex cursor-default items-center gap-1 rounded border border-border/80 px-1.5 font-mono tabular-nums text-muted-foreground",
                    big ? "h-7 text-[11px]" : "h-5 text-[10px]",
                  )}
                >
                  max {maxLev}x
                  <Info className="size-3" aria-hidden />
                </button>
              </TooltipTrigger>
              <TooltipContent side="left" className="max-w-[240px]">
                <p className="text-xs leading-snug">
                  {capReason ??
                    "Cap set by the MIDNAT risk engine for the current regime."}
                </p>
              </TooltipContent>
            </Tooltip>
          </span>
        </div>
        <div className="relative">
          {/* Remaining integer stops as quiet ticks; the traveled side stays clean */}
          {maxLev > 1 && maxLev <= 10 ? (
            <div
              aria-hidden
              className="pointer-events-none absolute inset-x-2 inset-y-0 z-0"
            >
              {Array.from({ length: maxLev }, (_, i) => i + 1)
                .filter((v) => v > leverage)
                .map((v) => (
                  <span
                    key={v}
                    className="absolute top-1/2 size-[3px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-muted-foreground/40"
                    style={{ left: `${((v - 1) / (maxLev - 1)) * 100}%` }}
                  />
                ))}
            </div>
          ) : null}
          <Slider
            data-testid="slider-leverage"
            aria-labelledby="label-leverage"
            value={[leverage]}
            min={1}
            max={maxLev}
            step={1}
            onValueChange={([v]) => setLeverage(v ?? 1)}
            // 48px touch track in big mode (DESIGN-MOBILE.md §4): Radix
            // positions the thumb absolutely, so root height is just the 4px
            // track; 22px padding each side lands the hit box at exactly 48px
            // while the visual track stays slim.
            className={cn("relative z-10", big && "py-[22px]")}
            trackClassName="h-1 bg-muted"
            rangeClassName={cn(
              "transition-colors duration-300",
              nearCap
                ? "bg-gradient-to-r from-primary via-warn to-warn"
                : "bg-gradient-to-r from-primary to-accent-bright",
            )}
            thumbClassName={cn(
              "border-2 transition-[border-color,box-shadow] duration-300",
              big ? "size-5" : "size-4",
              nearCap
                ? "border-warn shadow-[0_0_10px_hsl(var(--warn)/0.45)]"
                : "border-primary dark:border-accent-bright shadow-[0_0_10px_hsl(var(--primary)/0.35)] dark:shadow-[0_0_10px_hsl(var(--accent-bright)/0.4)]",
            )}
          />
        </div>
      </div>

      {/* Chain truth first: the contract decides whether this order can be
          opened, and when the chain cannot be read the product says new
          positions are unavailable instead of falling back to the engine. */}
       {chainError ? (
        <p
          data-testid="text-chain-unavailable"
          className="rounded-md border border-warn/30 bg-warn/10 px-3 py-2 text-xs leading-snug text-warn"
        >
          New positions temporarily unavailable. {NETWORK.label} cannot be read
          right now, so the protocol cannot price or accept an order. Existing
          positions are unaffected.
        </p>
      ) : blockingReason && !capacityConstrained ? (
        <p
          data-testid="text-chain-blocked-reason"
          className="rounded-md border border-warn/30 bg-warn/10 px-3 py-2 text-xs leading-snug text-warn"
        >
          {blockingReason}
        </p>
      ) : null}

      {capacityConstrained && !chainError ? (
        <div
          data-testid="panel-ticket-capacity"
          className="rounded-md border border-warn/30 bg-warn/10 px-3 py-2.5"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="font-sans text-xs font-semibold text-warn">
                {limitQueuesForCapacity
                  ? "This limit order will queue"
                  : "Order exceeds current capacity"}
              </p>
              <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">
                {canReduceToCapacity
                  ? `Up to ${fmtUsd(fromE6(capacityNotionalE6))} notional can execute now.`
                  : `Current ${market.symbol} ${side.toLowerCase()} executable capacity is below the ${fmtUsd(
                      fromE6(pretrade?.limits.minSizeE6 ?? 0n),
                    )} minimum order.`}
              </p>
            </div>
            {canReduceToCapacity ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="button-reduce-to-capacity"
                className="h-7 shrink-0 px-2 text-[10px]"
                onClick={() => {
                  setCollateralStr(formatE6Input(capacityCollateralE6));
                  setInlineError(null);
                }}
              >
                Use available
              </Button>
            ) : null}
          </div>
          {limitQueuesForCapacity ? (
            <p className="mt-1.5 font-sans text-[10px] leading-snug text-muted-foreground">
              Capacity is checked again at fill. Orders execute in full, never partially.
            </p>
          ) : null}
        </div>
      ) : null}

      {launchLocked && !blockingReason && !chainError ? (
        // Calm and factual: this testnet release is intentionally locked, not
        // broken, and closing/withdrawing/claiming are unaffected.
        <p
          data-testid="text-launch-locked-reason"
          className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs leading-snug text-muted-foreground"
        >
          New positions are held on this testnet release until its launch review
          is activated on chain. Closing positions and withdrawing stay
          available.
        </p>
      ) : null}

      {halted && !launchLocked && !blockingReason && !chainError ? (
        <p
          data-testid="text-halted-reason"
          className="rounded-md border border-short/30 bg-short/10 px-3 py-2 text-xs leading-snug text-short"
        >
          Trading is halted for {market.symbol}. Orders resume when the halt
          lifts.
        </p>
      ) : null}

      {refBlocked && !launchLocked && !halted && !blockingReason && !chainError ? (
        // WHAT/WHY/NEXT verbatim from the risk policy (server is the single
        // source of this copy); close and cancel flows stay fully available.
        <p
          data-testid="text-ref-blocked-reason"
          className="rounded-md border border-warn/30 bg-warn/10 px-3 py-2 text-xs leading-snug text-warn"
        >
          {market.openBlockReason ??
            `New exposure is paused for ${market.symbol}: reference ${market.referenceState.toLowerCase()}.`}
        </p>
      ) : null}

      {/* Integrity sits below the refusals, never in place of one. When the
          order is already blocked the trader has their answer; this only ever
          adds the state of the truth layer they are about to price against. */}
      {integrityWarn && !launchLocked && !halted && !blockingReason && !chainError ? (
        <div
          data-testid="text-integrity-warning"
          data-severity={integrityWarn.severity}
          className={cn(
            "rounded-md border px-3 py-2",
            integrityWarn.severity === "IMPAIRED"
              ? "border-short/30 bg-short/10"
              : "border-warn/30 bg-warn/10",
          )}
        >
          <p
            className={cn(
              "font-mono text-[10px] uppercase tracking-wide",
              integrityWarn.severity === "IMPAIRED" ? "text-short" : "text-warn",
            )}
          >
            Asset integrity {integrityWarn.severity.toLowerCase()}
            {integrityWarn.reasons.length > 0
              ? ` · ${reasonLabel(integrityWarn.reasons[0]!)}`
              : ""}
          </p>
          <p className="mt-1 text-xs leading-snug text-foreground/90">
            {integrityWarn.finding}
          </p>
        </div>
      ) : null}
    </>
  );

  /* Consequences + AI risk readout: the "what happens to me" half of the
     ticket. At xl this sits in its own column so it stays on screen instead
     of living behind the ticket's internal scroll. */
  const insightBlock = (
    <>
      {/* Consequences readout: size leads (with its arithmetic), the price
          ladder follows, cost closes the card. Never hidden. The liq rail is
          a danger meter on a 50% scale, amber under 10% to match the markets
          risk strip threshold; the printed pct stays the accessible truth. */}
      <dl
        data-testid="panel-consequences"
        className="divide-y divide-border/50 overflow-hidden rounded-lg border bg-surface"
      >
        <div className="flex items-baseline justify-between gap-3 px-3 py-2">
          <dt className="font-sans text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
            Position size
          </dt>
          <dd className="text-right">
            <span
              data-testid="text-preview-size"
              className="block font-mono text-[15px] font-semibold leading-none tabular-nums"
            >
              {sizeUsd > 0 ? fmtUsd(sizeUsd) : "--"}
            </span>
            {sizeUsd > 0 ? (
              <span className="mt-1 block font-mono text-[10px] leading-none tabular-nums text-muted-foreground">
                {fmtUsd(collateral)} {"\u00d7"} {leverage}x
              </span>
            ) : null}
          </dd>
        </div>
        {orderType === "LIMIT" && collateral > 0 ? (
          <div className="flex items-center justify-between gap-3 px-3 py-1.5 bg-secondary/50">
            <dt className="font-sans text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
              Margin to reserve
            </dt>
            <dd
              data-testid="text-preview-reserved"
              className="text-right font-mono text-[13px] tabular-nums"
            >
              {fmtUsd(collateral)}
              <span className="mt-0.5 block font-mono text-[10px] leading-none tabular-nums text-muted-foreground">
                Locked while order rests
              </span>
            </dd>
          </div>
        ) : null}
        <div className="flex items-center justify-between gap-3 px-3 py-1.5">
          <dt className="font-sans text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
            {orderType === "LIMIT" ? "Worst entry" : "Est. entry"}
          </dt>
          <dd
            data-testid="text-preview-entry"
            className="text-right font-mono text-[13px] tabular-nums"
          >
            {entryBasis !== null ? fmtPrice(entryBasis) : "--"}
            {orderType === "MARKET" && preview ? (
              <span className="mt-0.5 block font-mono text-[10px] leading-none tabular-nums text-muted-foreground">
                anchor {fmtPrice(preview.mark)}{" "}
                {preview.estExecution >= preview.mark ? "+" : "-"}{" "}
                {preview.totalCostBps.toFixed(1)} bps
              </span>
            ) : null}
          </dd>
        </div>
        {orderType === "MARKET" && preview ? (
          // V2 P2 (directive section 31): the crossing cost is never hidden
          // in the price -- spread and size impact get their own lines.
          <>
            <div className="flex items-center justify-between gap-3 px-3 py-1.5">
              <dt className="font-sans text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                Spread
              </dt>
              <dd
                data-testid="text-preview-spread"
                className="font-mono text-xs tabular-nums text-muted-foreground"
              >
                {preview.baseSpreadBps === null
                  ? "--"
                  : `${preview.baseSpreadBps.toFixed(1)} bps`}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-3 px-3 py-1.5">
              <dt className="font-sans text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                Size impact
              </dt>
              <dd
                data-testid="text-preview-impact"
                className="font-mono text-xs tabular-nums text-muted-foreground"
              >
                {preview.impactBps === null
                  ? "--"
                  : `${preview.impactBps.toFixed(1)} bps`}
              </dd>
            </div>
          </>
        ) : null}
        <div className="flex items-center justify-between gap-3 px-3 py-1.5">
          <dt className="font-sans text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
            Est. liquidation
          </dt>
          <dd
            data-testid="text-preview-liq"
            className={cn(
              "font-mono text-[13px] tabular-nums",
              liqPriceToneClass(estTone),
            )}
          >
            {estLiq !== null ? fmtPrice(estLiq) : "--"}
          </dd>
        </div>
        {liqDistancePct !== null ? (
          <div className="flex items-center gap-3 px-3 py-1.5">
            {/* Named for what it measures. An open position's distance runs
                from the anchored mark; this one runs from the entry this
                ticket estimates, and the two must never be read as one. */}
            <dt className="shrink-0 font-sans text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
              Est. liq. dist
            </dt>
            <span
              aria-hidden
              className="h-[3px] min-w-6 flex-1 overflow-hidden rounded-full bg-border/60"
            >
              <span
                className={cn(
                  "block h-full rounded-full transition-[width,background-color] duration-200 motion-reduce:transition-none",
                  liqBarToneClass(estTone),
                )}
                style={{
                  width: `${Math.min(100, Math.max(0, (1 - Math.min(liqDistancePct, 50) / 50) * 100))}%`,
                }}
              />
            </span>
            <dd
              data-testid="text-preview-liq-distance"
              className={cn(
                "shrink-0 font-mono text-[13px] tabular-nums",
                liqDistToneClass(estTone),
              )}
            >
              {fmtPct(liqDistancePct, { signed: false })}
            </dd>
          </div>
        ) : null}
        <div className="flex items-center justify-between gap-3 px-3 py-1.5">
          <dt className="font-sans text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
            5% adverse move
          </dt>
          <dd
            data-testid="text-preview-adverse"
            className={cn(
              "font-mono text-[13px] tabular-nums",
              sizeUsd > 0 ? "text-short" : "text-muted-foreground",
            )}
          >
            {sizeUsd > 0 ? fmtPnl(-sizeUsd * 0.05) : "--"}
          </dd>
        </div>
        <div className="flex items-center justify-between gap-3 px-3 py-1.5">
          <dt className="font-sans text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
            Est. funding / 24h
          </dt>
          <dd
            data-testid="text-preview-funding"
            className={cn(
              "font-mono text-xs tabular-nums",
              sizeUsd > 0 &&
                funding24hUsd !== null &&
                Math.abs(funding24hUsd) >= 0.01
                ? signCls(funding24hUsd)
                : "text-muted-foreground",
            )}
          >
            {sizeUsd > 0 && funding24hUsd !== null
              ? Math.abs(funding24hUsd) >= 0.01
                ? fmtPnl(funding24hUsd)
                : "\u2248 $0.00"
              : "--"}
          </dd>
        </div>
        <div className="flex items-center justify-between gap-3 px-3 py-1.5">
          <dt className="font-sans text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
            Trading fee
          </dt>
          <dd className="font-mono text-xs tabular-nums text-muted-foreground">
            0.00 &middot; no protocol fee charged
          </dd>
        </div>
      </dl>

      <OrderIntelligenceCard big={big} />
    </>
  );

  /** Sheet keeps the classic single stack; the panel splits it at xl. */
  const controls = (
    <>
      {formControls}
      {insightBlock}
    </>
  );

  const ctaBlock = (
    <>
      {address && !wrongNetwork && canFundForOrder && phase === "edit" ? (
        <p
          data-testid="text-ticket-funding-required"
          className="rounded-md border border-border/60 bg-muted/40 px-3 py-2 font-sans text-[11px] leading-snug text-muted-foreground"
        >
          Deposit {fmtUsd(fromE6(pretrade?.limits.depositNeededE6 ?? 0n))} into your Trading Account first.
          Vault LP funds are separate.
        </p>
      ) : null}
      {!address ? (
        <Button
          data-testid="button-ticket-connect"
          className={cn(
            "w-full font-semibold",
            big ? "h-[52px] text-base" : "h-11 text-sm",
          )}
          onClick={() =>
            requestConnect({ kind: "OPEN_ORDER", symbol: market.symbol })
          }
        >
          Connect to trade
        </Button>
      ) : wrongNetwork ? (
        <Button
          data-testid="button-ticket-switch-network"
          variant="outline"
          className={cn(
            "w-full border-warn/50 font-semibold text-warn hover:text-warn",
            big ? "h-[52px] text-base" : "h-11 text-sm",
          )}
          onClick={() => void switchNetwork()}
        >
          Switch to {NETWORK.label}
        </Button>
      ) : canFundForOrder ? (
        <Button
          type="button"
          data-testid="button-ticket-fund-account"
          variant="outline"
          className={cn(
            "w-full font-semibold",
            big ? "h-[52px] text-base" : "h-11 text-sm",
          )}
          onClick={() => setFundDialogOpen(true)}
        >
          Fund Trading Account
        </Button>
      ) : flow === "review" ? (
        // Phase 1 of 2: validate and move to Review. Nothing is sent here
        // (V2 §14: the first tap never executes).
        <Button
          data-testid="button-review-order"
          disabled={!valid}
          onClick={() => {
            setInlineError(null);
            setPhase("review");
          }}
          className={cn(
            "w-full font-semibold",
            big ? "h-[52px] text-base" : "h-11 text-sm",
            side === "LONG"
              ? "bg-long text-long-foreground hover:bg-long"
              : "bg-short text-short-foreground hover:bg-short",
          )}
        >
          Review {sideWord.toLowerCase()} order
        </Button>
      ) : (
        <Button
          data-testid="button-submit-order"
          disabled={!valid || pending}
          onClick={() => void submit()}
          className={cn(
            "w-full font-semibold",
            big ? "h-[52px] text-base" : "h-11 text-sm",
            side === "LONG"
              ? "bg-long text-long-foreground hover:bg-long"
              : "bg-short text-short-foreground hover:bg-short",
          )}
        >
          {pending ? (
            <>
              <Loader2 className="size-4 animate-spin" aria-hidden />
              {pendingLabel}
            </>
          ) : (
            ctaLabel
          )}
        </Button>
      )}

      {inlineError ? (
        <p
          data-testid="text-order-error"
          className="text-xs leading-snug text-short"
          role="alert"
        >
          {inlineError}
        </p>
      ) : null}
    </>
  );

  // ---- Two-phase sheet surfaces (DESIGN-MOBILE.md V2 §14-§16) ----

  const riskLine = (
    <p
      data-testid="text-sheet-risk"
      className="flex items-center justify-between font-mono text-[11px] tabular-nums text-muted-foreground"
    >
      <span>{sizeUsd > 0 ? `${fmtUsd(sizeUsd)} size` : "Size --"}</span>
      <span>
        {estLiq !== null
          ? `liq ${fmtPrice(estLiq)}${
              liqDistancePct !== null
                ? ` (${fmtPct(liqDistancePct, { signed: false })})`
                : ""
            }`
          : "liq --"}
      </span>
    </p>
  );

  const reviewBlock = (
    <div className="space-y-4" data-testid="panel-order-review">
      <div className="rounded-lg border bg-surface px-3 py-3">
        <p className="font-sans text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
          Step 2 of 2 {"\u00b7"} Review
        </p>
        <p className="mt-1.5 font-sans text-base font-semibold">
          <span className={side === "LONG" ? "text-long" : "text-short"}>
            {sideWord}
          </span>{" "}
          {market.symbol} {leverage}x{" "}
          {orderType === "MARKET" ? "market" : "limit"}
        </p>
        <p className="mt-1 font-mono text-xs leading-relaxed tabular-nums text-muted-foreground">
          {preview
            ? `executes on chain at ${fmtPrice(preview.estExecution)} incl. spread and impact, or better`
            : "executes on chain at the contract\u2019s quoted price"}
        </p>
      </div>
      {stepPlan.length > 1 ? (
        <p
          data-testid="text-review-steps"
          className="rounded-md border border-border/60 bg-surface px-3 py-2 font-sans text-[11px] leading-snug text-muted-foreground"
        >
          {stepPlan.length} wallet signatures:{" "}
          {stepPlan.join(", ").toLowerCase()}. Each one is a transaction on{" "}
          {NETWORK.label}.
        </p>
      ) : null}
      {orderType === "LIMIT" ? (
        <p className="rounded-md border border-border/60 bg-surface px-3 py-2 font-sans text-[11px] leading-snug text-muted-foreground">
          Your limit travels to the contract as the worst price it may fill at.
          If execution moves past {limitPx === null ? "it" : fmtPrice(limitPx)}{" "}
          before this transaction lands, the contract refuses it and nothing
          opens.
        </p>
      ) : null}
      {insightBlock}
      <p className="px-1 font-sans text-[11px] leading-snug text-muted-foreground">
        Nothing has been signed yet. Confirm below sends the transaction to{" "}
        {NETWORK.label}, and the contract prices it at execution.
      </p>
    </div>
  );

  const doneSide: TicketSide = doneResult?.side ?? side;

  const doneBlock = doneResult ? (
    <div
      className="flex flex-col items-center gap-5 px-2 pt-10 text-center"
      data-testid="panel-order-done"
    >
      <span
        aria-hidden
        className={cn(
          "grid size-14 place-items-center rounded-full border-2",
          doneSide === "LONG"
            ? "border-long text-long"
            : "border-short text-short",
        )}
      >
        <Check className="size-7" />
      </span>
      <div className="space-y-1.5">
        <p
          data-testid="text-done-headline"
          className={cn(
            "font-mono text-lg font-semibold tracking-[0.08em]",
            doneSide === "LONG" ? "text-long" : "text-short",
          )}
        >
          {`${doneResult.side} OPENED`}
        </p>
        <p className="font-mono text-[13px] tabular-nums text-muted-foreground">
          entry {fmtPrice(doneResult.entryPrice)} {"\u00b7"}{" "}
          {fmtUsd(doneResult.collateralUsd)} at {doneResult.leverage.toFixed(1)}
          x
        </p>
      </div>
      <p className="font-sans text-xs text-muted-foreground">
        Position #{doneResult.id.toString()} is settled on {NETWORK.label}. The
        chain is the record.
      </p>
    </div>
  ) : null;

  const unknownBlock = (
    <div
      className="flex flex-col items-center gap-4 px-4 pt-12 text-center"
      data-testid="panel-order-unknown"
    >
      <Loader2 className="size-6 animate-spin text-warn" aria-hidden />
      <p className="font-sans text-sm font-semibold">
        Transaction status unknown
      </p>
      <p className="max-w-[38ch] font-sans text-xs leading-relaxed text-muted-foreground">
        The transaction was submitted but the network has not reported an
        outcome. Checking the chain now -- nothing is treated as failed until
        the chain says so.
      </p>
    </div>
  );

  if (layout === "sheet") {
    // Keyboard law (DESIGN-MOBILE.md §7): the footer is pinned outside the
    // scroll area. Two-phase law (V2 §14): the first tap reviews, only
    // Confirm executes, and success / unknown live INSIDE the sheet.
    return (
      <div
        className="flex min-h-0 flex-1 flex-col"
        data-testid="panel-order-ticket"
      >
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
          {phase === "review"
            ? reviewBlock
            : phase === "done"
              ? doneBlock
              : phase === "unknown"
                ? unknownBlock
                : controls}
        </div>
        {phase === "unknown" ? null : (
          <div className="shrink-0 space-y-2 border-t border-border/60 bg-background p-4 pb-[calc(1rem+env(safe-area-inset-bottom))]">
            {phase === "done" ? (
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  data-testid="button-done-view-record"
                  className="h-[52px] flex-1 font-medium"
                  onClick={() => requestClose(() => navigate("/positions"))}
                >
                  View position
                </Button>
                <Button
                  data-testid="button-done-dismiss"
                  className="h-[52px] flex-1 font-semibold"
                  onClick={() => requestClose()}
                >
                  Done
                </Button>
              </div>
            ) : phase === "review" ? (
              <>
                {riskLine}
                <div className="flex gap-2">
                  <Button
                    variant="outline"
                    data-testid="button-review-back"
                    className="h-[52px] w-24 shrink-0 font-medium"
                    onClick={() => setPhase("edit")}
                  >
                    Back
                  </Button>
                  <Button
                    data-testid="button-submit-order"
                    disabled={pending}
                    onClick={() => void submit()}
                    className={cn(
                      "h-[52px] min-w-0 flex-1 text-base font-semibold",
                      side === "LONG"
                        ? "bg-long text-long-foreground hover:bg-long"
                        : "bg-short text-short-foreground hover:bg-short",
                    )}
                  >
                    {pending ? (
                      <>
                        <Loader2 className="size-4 animate-spin" aria-hidden />
                        {pendingLabel}
                      </>
                    ) : (
                      `Confirm ${sideWord} ${leverage}x`
                    )}
                  </Button>
                </div>
                {inlineError ? (
                  <p
                    data-testid="text-order-error"
                    className="text-xs leading-snug text-short"
                    role="alert"
                  >
                    {inlineError}
                  </p>
                ) : null}
              </>
            ) : (
              <>
                {riskLine}
                {ctaBlock}
              </>
            )}
          </div>
        )}
      </div>
    );
  }

  // Desktop panel (directive P0.2): one vertical stack in a full-height
  // rail; the CTA is pinned below and never leaves the viewport. The rail
  // spans the chart and tables rows, so the whole ticket fits above the
  // fold; overflow-y-auto stays as a fallback for short windows. On
  // stacked (<lg) windows the aside is not height-bound and flows.
  return (
    <div
      className="flex min-h-0 flex-col lg:h-full"
      data-testid="panel-order-ticket"
    >
      <div className="space-y-2 p-3 pb-2 lg:min-h-0 lg:flex-1 lg:overflow-y-auto">
        {controls}
      </div>
      <div className="shrink-0 space-y-2 border-border/60 p-3 pt-0 lg:border-t lg:bg-card/70 lg:pt-2">
        {ctaBlock}
      </div>
    </div>
  );
}
