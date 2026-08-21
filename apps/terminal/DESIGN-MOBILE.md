# MIDNAT App, Mobile Contract (binding)

Companion to `DESIGN.md` (which stays authoritative for tokens, type, glass, motion,
truth laws). This file governs the COMPACT and MEDIUM window classes of `apps/terminal`.
Source direction: owner's Master Mobile UX Prompt (Aug 2026). Rule zero from it:

> Same product. Same intelligence. Same visual system. Different interaction architecture.

Mobile is NOT the desktop stacked vertically. It is task-oriented screens, one primary
task per viewport.

## 1. Window classes (not device names)

| Class | Width | Architecture |
|---|---|---|
| COMPACT | `< 768px` (`< md`) | Phone architecture in this file |
| MEDIUM | `768 to 1023px` | Stacked hybrid: desktop panels in one column, generous targets |
| EXPANDED | `>= 1024px` (`lg+`) | Desktop terminal per DESIGN.md §8, unchanged |

Tailwind mapping: compact rules use `md:` to undo, desktop rules use `lg:` as today.
Never `if (isMobile)` device sniffing; width classes only. One exception is allowed:
a `useWindowClass()` hook reading `matchMedia` for conditional COMPONENT choice
(sheet vs aside). It must key on the same 768/1024 boundaries.

## 2. Honest scope (what mobile does NOT fake)

The engine has: 3 markets, mark/index per market, regimes with breathing caps, market
and limit orders (all or nothing fills, no partials), positions with liq price, a vault.
It does NOT have: an order book, a public trade feed, TP/SL, stop orders, margin modes,
add margin, netting, push notifications, websockets (polling 2.5 to 5s).

Therefore mobile ships NO Book tab, NO Trades tab, NO TP/SL editor, NO stop tickets,
NO fake depth. Empty theater is a firing offense (landing law, applies here). Haptics:
skipped (web demo, unreliable across iOS browsers). Full screen chart: skipped
(iOS Safari lacks element fullscreen; landscape already gives the chart more height).

## 3. Navigation architecture (COMPACT)

Bottom tab bar (glass dock, persistent), exactly four destinations (V2, Aug 2026):

```
Trade    Portfolio    Vault    More
```

- (V2 supersedes the older Markets-home architecture.) Trade IS the home tab;
  the dock stays visible on `/trade/:symbol`. `/markets` (full list) and
  `/positions` (segmented Positions | Orders | History) remain as routes,
  reached from More and in-flow links; the market picker sheet covers
  day-to-day switching.
- Top bar (compact): wordmark, regime chip (dot-only below sm), theme toggle,
  wallet. The theme toggle is PERMANENTLY visible at every width (closure
  item 1): width comes from compression (px-3 header, tighter chip gaps,
  4+4 address below sm), never from dropping theme access. More > Appearance
  stays as the secondary door.
- Wallet on compact: connect opens a bottom sheet (vaul) with the same wallet rows
  as desktop, plus a drag handle and explicit X close (scrim tap is unreliable in
  webviews); success auto-closes. Not-installed rows are universal-link handoffs
  (OKX deep link / MetaMask app link) that reopen this dapp inside the wallet app
  and return with that wallet preselected (10 min TTL). In-wallet browsers (OKX
  app, MetaMask app) connect in place via their injected provider. The connected
  chip opens an account sheet: wallet name + full address, Switch to X Layer
  Testnet when on the wrong network, Copy address, View on explorer, Portfolio,
  Switch wallet, Disconnect. The account sheet rides the shared ownership-safe
  hardware-back rail (`useSheetBackClose`): back dismisses the sheet, never the
  page; actions that navigate or reopen the connect flow run through
  `closeThen` after the sheet's history entry is consumed. In the
  wrong-network state the compact chip (below sm) shows the warn dot + alert
  badge and yields the address to the sheet.

## 4. Screen specs (COMPACT)

### /markets, the mobile home
- Page title row: "Markets" + FreshnessDot; engine headline one liner underneath
  (muted, truncates).
- If connected AND exposure exists: risk strip card on top, `n positions · uPnL
  +$x.xx · worst liq y.y% away`, tap -> `/positions`. No exposure: strip absent.
  This is account status, not engagement bait. No trending, no fire emojis, ever.
- Market rows (h-16, full row tappable, chevron-free):
  - Left: `NVDA-PERP` (13px semibold) over company name (12px muted).
  - Right: mark price (mono 15px) over 24h% (signed, long/short color + sign).
  - Sub-badges inline where meaningful: regime-driven cap (`5x cap now`), HALTED chip.
- Data: existing `useListMarkets` poll. STALE >= 6s dims prices exactly like desktop.

### /trade/:symbol, Market Detail (the core mobile workspace)
Vertical order, portrait:
1. Sticky instrument header (solid bg, hairline bottom): row 1: back chevron
   (to `/markets`, 44px target), symbol switcher (existing dropdown, compact),
   regime chip. Row 2: mark price (mono, 26px) + 24h% signed; row 3 (11px mono
   muted): `Mark 184.48 · Index 184.39` + FreshnessDot + STALE label when stale.
2. Interval chips `1m 5m 15m 1h 4h 1d` (existing set, 44px touch rows, visual h-8).
3. Chart, `~40dvh` (min 240px, max 45dvh). lightweight-charts native touch: pinch
   zoom, horizontal pan through time. Page owns vertical scroll (chart never traps it).
4. Market info block (solid card): funding/hr signed, OI long/short, 24h vol,
   cap chip with reason tooltip (tap works, Radix), next transition countdown line.
5. Resting orders line (only if any on this symbol): `2 resting limit orders ->`
   links `/positions` Orders segment.
6. YOUR POSITION strip (only when exposure in this symbol, sticky above action bar,
   solid card, tap -> Position Sheet): `LONG 5x · +$12.40 · Liq 4.2% away`. Side in
   text + color, PnL signed mono, liq distance always visible (master prompt §16).
7. Sticky action bar (glass, above safe area): two half-width buttons, h-13:
   `Long / Buy` (left, --long fill) | `Short / Sell` (right, --short fill). Order
   NEVER swaps (§12). Tap opens Trade Sheet preloaded with that side. HALTED regime:
   both buttons stay enabled but labeled per ticket rules (limit placement is legal
   during halt; the sheet explains, CTA inside enforces engine truth).

### Trade Sheet (order entry, COMPACT only)
- Vaul drawer, ~92dvh, grabber, glass per DESIGN.md glass map (modal layer).
- Content is the SAME OrderTicket brain as desktop (one component, ticket state
  hoisted to the Trade page so the draft survives sheet close, side switches,
  rotation; §21/§39). Desktop aside and mobile sheet render the same state.
- The Midnat Intelligence card rides along in the ticket's insight block with
  the full DESIGN.md §13 lifecycle (draft-bound, Analyzing / Current / Outdated
  / Unavailable). Tapping it opens the Inspector on the ORDER tab. Compact has
  no conditions rail, so the Inspector MARKET tab is the conditions surface
  here; the market info card carries the deterministic facts inline.
- Mobile ergonomics inside the sheet: inputs h-12 `text-base` (16px kills iOS focus
  zoom), side segment at top (preselected, still switchable), Market | Limit chips,
  collateral quick chips (25 50 100 250 USD₮0), leverage slider (48px thumb track
  area) with live cap clamp + amber rests-note (existing logic), est entry / est liq
  / fees lines always visible ABOVE the CTA block.
- CTA block is a non-scrolling sheet footer: full-width h-13 CTA (`Place limit Long
  NVDA 8x` verbs, exact DESIGN.md §9 states) + one-line inline error region under it
  (server reason, never a bare toast at top; §59). Footer sits above keyboard
  (viewport meta `interactive-widget=resizes-content`) and above safe area.
- Dismiss: swipe down or scrim tap. Draft is preserved (state lives in page). No
  discard confirm needed because nothing is lost.
- Success: sheet closes, toast echo (existing), position strip appears live. No
  celebration, no confetti, ever.

### Position Sheet (manage exposure)
- Vaul drawer, content height. Header: `NVDA-PERP` + side chip + `5x`.
- Rows (mono values, 13px labels): Size, Entry, Mark, Unrealized PnL (signed),
  Liquidation price + `x.x% away`, Collateral.
- Actions, spatially separated (§11): primary quiet `View all positions` link and
  destructive `Close position` (full width, --short outline). Close is two-step in
  place: tap -> button becomes `Confirm close, realizes PnL at mark` for 5s ->
  confirm fires the existing close mutation. No popover on sheet, no sheet on sheet.
- Close ≠ Short stays law: the only close lives here and in tables, labeled Close.

### /positions
- Segmented control (48px targets): `Positions n | Orders n | History`.
- Position cards (not tables; §54 no horizontal scroll for core risk):
  line 1: symbol + SideChip + lev, uPnL right (signed mono).
  line 2 (12px muted mono): size · entry -> mark · `Liq 4.2%`.
  Tap card -> Position Sheet. Sort: nearest liquidation first (risk sort default).
- Orders cards: symbol + side + `LIMIT`, limit price vs current mark (both mono),
  status chip, `Cancel` button (h-11, right aligned, its own row edge; §47).
- History cards: closed/liquidated positions, realized PnL, LIQUIDATED badge.
- All three reuse the exact desktop queries and invalidation flows.

### /portfolio (V2 closure: mobile-native, glanceable-first)
- COMPACT leads with ONE dense glance module (`panel-portfolio-glance`), not
  four oversized stat cards: Unrealized PnL + Collateral deployed on top
  (20px mono), Open positions + Realized PnL as a compact second row (15px).
  Same four derivations as desktop, `-compact` suffixed testids.
- Then the Risk section (RiskCenter: exposure split, liquidation ladder
  nearest-first, stress rows), the glanceable risk digest. Then open
  positions + history as position cards. Desktop (md+) keeps its stat grid
  and tables untouched.
- No Equity / Available / margin-ratio numbers: the engine has no account
  balance endpoint, and portfolio never invents one.

### /vault (V2 closure: mobile-native hierarchy)
- COMPACT is ONE dense module (`panel-vault-glance`): TVL + 7d APR hero row,
  Utilization row with its bar, Capacity row with % filled, Vault PnL 30d row
  with the "Not a projection" line, then a read-only truth line ("Read-only.
  Deposits open with the on-chain vault at mainnet launch...").
- How-it-works renders as numbered rows in one card on compact
  (`row-vault-step-NN`); desktop keeps the 3-card grid and bottom truth line.
- NO Deposit / Withdraw CTAs anywhere: they are not implemented. The vault
  page stays honest read-only telemetry until the on-chain vault ships.

## 5. Global mobile laws

1. Safe areas: `viewport-fit=cover`; dock, action bar, sheet footers pad with
   `env(safe-area-inset-bottom)`. No financial CTA at pixel 0.
2. Touch targets: interactive >= 44px (visual size may be smaller with padded hit
   area). Primary CTAs h-12+. High consequence controls never adjacent to casual ones.
3. Numbers stay JetBrains Mono tabular. Price scale on detail header caps at 26px.
4. Staleness: FreshnessDot + dimming rules identical to desktop. On `visibilitychange`
   -> visible, invalidate market/position/order queries so a resumed phone never
   shows stale-as-live (§62). TanStack focus refetch stays on.
5. Errors inline near source, server reason verbatim (DESIGN.md law 7 applies
   unchanged inside sheets).
6. Reduced motion kills sheet slide + flashes (existing media query).
7. Every new interactive/data element carries `data-testid`.
8. No casino patterns: no trending, no push bait, no streaks, no big win modals.
9. Long / Buy always left and green family; Short / Sell always right and red.
   Everywhere, forever.
10. MEDIUM class: current stacked layout stays legal, but inherits compact touch
    sizing for ticket controls and dock behavior (dock shows, tables allowed).

## 6. QA gates (before calling mobile done)

- 390x844 dark + light: markets, detail (flat + position + halted), sheet open,
  positions segments, portfolio, vault.
- 320px narrow: no clipped liq/PnL, no horizontal scroll of core risk.
- Keyboard open in Trade Sheet: CTA visible, risk lines visible.
- Desktop 1440 regression: zero visual change vs pre-mobile screenshots.
- Tester pass: browse -> long via sheet -> strip appears -> manage -> close;
  limit park -> orders segment -> cancel; theme toggle both modes.

## 7. Context layer additions

- Market info card (detail screen) leads with two rows before funding:
  "Underlying market" (state plus opens/closes countdown) and "Since cash
  close" (close price muted plus signed pct). Same facts the desktop strip
  carries at >= 1180px; compact and medium never lose them.
- Trade Sheet inherits the two new consequence rows (5% adverse move,
  Est. funding / 24h) from the shared ticket automatically.
- Portfolio gains the same Risk card as desktop (exposure split, liquidation
  ladder, stress test). Single column card stack, no horizontal scroll at
  390 or 320.

## 8. Intelligence on compact (V3 closure)

See DESIGN.md §13 for the full contract. Compact-specific laws:

- **One sheet.** The Inspector is a vaul `Drawer` at `h-[96dvh]`: context
  header, scrollable body, sticky composer. There is no second chat window,
  no order modal, no oracle popup. Every door opens this.
- **The orb is in the header, not floating.** A floating orb above the dock
  was built and rejected: it covered live numbers in the market info card.
  The header is sticky at every width, so the door never moves between form
  factors. Below 360px the wordmark drops to the seam mark alone to make
  room. On Trade the full-width intelligence rail remains the thumb-
  reachable door.
- **Four tabs maximum.** POSITION replaces ORDER while a position is the
  subject; five columns overflow at 320px.
- **Hand over, never stack.** The position sheet dismisses itself through
  `closeThen(...)` before opening the Inspector, because two vaul drawers fight
  over the same history entry. Back/close reuses the V2 ownership and
  single-flight laws.
- **Keyboard** (§50): dynamic viewport units, composer above the keyboard,
  no focus zoom. Soft-keyboard behaviour is verified on a real device only;
  Chromium emulation may never be reported as VERIFIED.
- **Composer focus is opt-in.** Only the orb requests it. A rail or card
  opening the sheet must not raise the keyboard over the content.

## 9. QA gates for intelligence

- 320 / 360 / 390 / 430: tab strip does not overflow, no horizontal scroll,
  header does not clip the wallet CTA.
- Open from rail, from order card, from position sheet, from the orb: all
  land in the same sheet with the right context header.
- Close by X, by backdrop, and by the back gesture: each exactly once, no
  orphaned history entries.
