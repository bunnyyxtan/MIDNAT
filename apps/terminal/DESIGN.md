# MIDNAT App: Design Contract (binding)

This file governs `apps/terminal` only. The public site moved to its own repo on
Aug 18 and carries its own contract there. The two never share code, which is now
true by construction. The site sells the dawn; the app IS the night shift. Any
future change to the app UI must obey this file or update it deliberately.

## 1. Concept: "Night Desk"

The professional's desk after the closing bell. Wall Street sleeps; this desk does not.
Calm, dark, precise. The only light is the green glow of live markets breathing at 2am.
Premium here means: quiet confidence, zero casino energy, numbers you can trust at a
glance. Financial truth beats decoration, calm beats spectacle.

Brand kinship with landing: same green family (evergreen → #3CA56E → #4ADE8C), same
Satoshi voice, same JetBrains Mono numerals. Differences: NO grain texture (landing-only
device), no Fraunces serif, darker default mood, far higher data density.

## 2. Non-negotiable laws

1. **No grain, no noise textures.** In-app surfaces are clean.
2. **Never optimistic-UI a financial action.** Order CTA shows pending state until the
   server responds. Positions table is the authoritative record; toasts are echoes.
3. **Both themes ship.** Dark is default ("Night Desk"); light ("Morning Desk") is a
   first-class citizen. Every component tested in both.
4. **Numbers are always JetBrains Mono with `tabular-nums`.** Decimal-aligned columns.
5. **Price flashes are brief** (≤300ms) then return to neutral. No persistent pulsing,
   no glow loops, no celebratory animation on fills.
6. **Staleness is visible.** Data older than 6s dims + shows STALE; feed errors show
   RECONNECTING. Never blank a panel that has last-known data; never let stale look live.
7. **Errors say WHAT / WHY / NEXT** in plain language, inline near their source.
   Toast errors carry the server's reason, never "Something went wrong".
8. **Close ≠ Sell.** Closing a position is its own labeled action with its own confirm.
9. **Regime is always visible** (LIVE / AFTER_HOURS / WEEKEND / HALTED), in the top
   bar globally and next to the instrument on trade.
10. **Leverage cap is the engine's voice.** Show the cap AND its one-line reason.
11. **Reduced motion respected** (`prefers-reduced-motion` kills flashes/transitions).
12. **No em dashes anywhere.** Not in UI copy, not in code comments, not in the
    documentation. No emojis. No gamification (no confetti, streaks, XP).

## 3. Navigation decision (research-backed)

**Desktop: slim glass top bar (h-14), not a sidebar, not a hover dock.**

Rationale, recorded so we never relitigate:
- Hyperliquid, Aevo, Paradex, Vertex, dYdX all use a top bar; the terminal needs every
  horizontal pixel for chart + ticket. GMX affords its left sidebar only because its
  AMM layout has no book/depth column.
- NN/g: vertical nav earns its width when items are many (8+) and need scanning. We
  have exactly three destinations: Trade, Vault, Portfolio.
- A hover-only bottom dock fails touch devices and discoverability; premium is not
  hiding primary navigation.
- Brand continuity: the landing also navigates on top.

Top bar contents, left → right:
`MIDNAT wordmark (Satoshi, links to /trade) · Trade · Vault · Portfolio | regime chip · theme toggle · wallet button/chip`

**Desktop bottom status bar (h-8):** engine dot + "Engine live" / degraded, global regime,
oracle age ("Oracle 2s"), engine confidence pct. The Hyperliquid "Online" pattern, our
trust surface. Font mono 11px.

**Mobile (<lg):** governed by `DESIGN-MOBILE.md` (binding companion, Aug 2026).
Compact phones get task-oriented screens (Markets, Market Detail with sticky
Long/Short bar, Trade Sheet, Positions, Portfolio, Vault) and a 4-tab glass dock;
NOT the desktop stacked. Status bar hidden on mobile (regime chip carries state).

## 4. Color tokens

Space-separated HSL in `src/index.css`, consumed as `hsl(var(--token))`. Semantic
trading tokens are separate from shadcn UI tokens. Market colors are NOT success/error.

### Dark, "Night Desk" (default, `.dark`)
| Token | HSL | Role |
|---|---|---|
| `--background` | `160 12% 4.5%` | ground, green-black (never pure black) |
| `--surface` | `158 10% 6.5%` | panel ground (chart, tables) |
| `--card` | `158 9% 8.5%` | elevated cards, ticket |
| `--border` | `158 9% 14%` | hairlines |
| `--foreground` | `150 14% 93%` | primary text |
| `--muted-foreground` | `152 7% 62%` | secondary text |
| `--primary` | `149 47% 44%` | brand interactive (#3CA56E) |
| `--primary-foreground` | `160 20% 3%` | ink on primary |
| `--accent-bright` | `146 66% 58%` | #4ADE8C, luminous step, sparing |
| `--long` | `146 66% 58%` | market up / long side |
| `--long-foreground` | `160 25% 6%` | ink on long fills |
| `--short` | `0 65% 60%` | market down / short (clean red, not rust) |
| `--short-foreground` | `0 0% 98%` | ink on short fills |
| `--warn` | `42 92% 58%` | stale, caution, AFTER_HOURS |
| `--halted` | `0 65% 60%` | HALTED regime |
| `--destructive` | `0 65% 56%` | destructive UI actions |
| `--ring` | `149 47% 44%` | focus |
| `--selection` bed/ink | `149 47% 44%` / `160 20% 3%` | text selection (landing law) |

Glass (dark): fills sit a step LIGHTER than the ground, smoke rather than ink.
A vertical smoke gradient `158 11% 14.5%` to `158 11% 10.5%` at 0.985, blur
20px (nav) / 28px (modal), specular band at `152 30% 92% / 0.11`, two-tone rim
(lit top `150 30% 96% / 0.13`, shaded bottom `0 0% 0% / 0.45`), refracted
border ring `hsl(158 9% 22% / 0.75)`.

### Light, "Morning Desk" (`:root`)
| Token | HSL | Role |
|---|---|---|
| `--background` | `150 30% 97.5%` | mist paper |
| `--surface` | `0 0% 100%` | panels |
| `--card` | `0 0% 100%` | cards |
| `--border` | `155 16% 88%` | hairlines |
| `--foreground` | `158 60% 9%` | evergreen ink |
| `--muted-foreground` | `156 12% 40%` | secondary |
| `--primary` | `158 84% 22%` | deep emerald interactive |
| `--accent-bright` | `149 47% 40%` | brand green step |
| `--long` | `145 70% 32%` | up (darkened for contrast) |
| `--short` | `0 68% 46%` | down |
| `--warn` | `36 90% 40%` | caution |
| `--selection` bed/ink | `167 50% 84%` / `158 96% 10%` | matches landing |

Glass (light): a vertical gradient `151 44% 98.4%` to `151 30% 94.6%` at 0.985,
blur 20px (nav) / 28px (modal), specular band at `0 0% 100% / 0.92`, two-tone
rim (lit top `0 0% 100% / 0.95`, shaded bottom `155 26% 70% / 0.55`), refracted
border ring `hsl(152 28% 76% / 0.55)`. The fill carries real mint body on
purpose: a near-white pane gives a white specular nothing to register against,
which is how the light glass ended up reading as paper. Content chips inside a
glass layer stay brighter than the pane, so the hierarchy runs pane -> chip.

Charts: candle up = `--long`, down = `--short`, grid lines `--border` at 50%,
crosshair `--muted-foreground`. Colors re-read on theme change.

## 5. Typography

- **Satoshi** (fontshare, 400/500/700): all UI text, nav, headings, buttons.
- **JetBrains Mono** (400/500/600): every numeral, meaning prices, PnL, sizes, addresses,
  timestamps, status bar. Always `font-variant-numeric: tabular-nums`.
- Scale (dense): 11px status bar, 12px table meta, 13px table body/ticket labels,
  14px base UI, 16px panel titles, 20 to 24px page headers, 26 to 30px hero numbers
  (mark price, TVL). Line-height tight (1.2 to 1.4). No thin weights on dark.

## 6. Glass map (exhaustive)

Glass ONLY on floating layers: top nav, mobile dock, wallet modal, dropdowns/popovers,
toasts. Data surfaces (chart panel, ticket, tables) are SOLID `--card` / `--surface`.
Legibility beats vibes on financial data. Never stack glass on glass.

Stat panels (`.panel-card`, Vault/Portfolio) are the one deliberate in-between: real
glass, the same material as the chrome, tuned for a surface that sits IN the page
rather than over it. They transmit (0.34-0.52) and carry `blur(22px) saturate(160-170%)`.
The occlusion law below does not apply to them, because nothing slides behind them:
they sit in document flow on the page background. They are not a floating layer and
must never be reused as one.

**Every glass layer in that list is an OCCLUDING layer**: page content slides
directly behind all of them and must not be readable through the pane. There are
two ways to buy that -- an opaque fill, or a blur wide enough that what comes
through is a wash. **This deployment buys it with blur.** An earlier pass took the
other road (every fill at 0.985) and the terminal went black: a body that transmits
nothing is paint with a hairline on top, whatever the shadows do. Owner's decision,
2026-08-19: the Apple material, restored everywhere it was lost.

So: **the nav, the status bar and the dock transmit (0.70-0.76) and carry
`blur(40px) saturate(180%)`.** The three are ONE material (`.glass-float` /
`.glass-chrome`), and that is a hard rule, not a preference: the top bar used to
composite to roughly 20% lightness over a 5% ground while the status bar was painted
at the page colour, and the two ends of the same screen disagreeing made the header
read as a foreign slab dropped onto the app. Chrome sits a few points above the
ground, never a shelf above it. `.glass-chrome-bottom` only flips the rim and the
drop, because a pane seen from below is lit on the side facing the room.
`saturate()` earns its place once there is colour coming through to enrich. At that
radius, body copy and large bold figures behind the pane resolve to colour, not
glyphs -- verify that when changing either number, because the two trade off. Keep
these figures and the stylesheet in step; a design contract that has drifted from
the file it governs is worse than no contract at all.

The wallet modal is the one pane allowed to sit glassier (0.72-0.78, `blur(48px)
saturate(190%)`). It is not an exception to the occlusion law but a different
solution to it: its body still transmits, and `.connect-overlay` frosts the entire
page behind it, so nothing legible reaches the panel in the first place. That is
the arrangement described at the end of this section, and it is the only surface
permitted to rely on it.

The recipe, in the order light hits a real pane:

1. **The body.** Smoke a step LIGHTER than the ground (dark) or a pale tint
   (light), translucent, so the room behind genuinely shows.
2. **The edge.** `background-clip: padding-box` stops the fill at the padding
   edge, so the 1px border ring is pure backdrop, blurred. A refracted rim, not
   a painted line.
3. **The specular.** One diagonal band across the top-left corner, static.
   Glass catches one light source; a sheen that travels is a toy.
4. **The rim and the drop.** Lit top inset, shaded bottom inset, then a tight
   contact shadow under a wide ambient one. Two-tone, because a pane lit on
   every edge reads as a sticker.

**The fallback is real, and it is the body now.** With no `backdrop-filter` a
transmitting fill would leak content, so `@supports` gives the floating layers an
opaque body and a plain border. Engines that claim support and drop it at runtime
(Android Chrome under memory pressure) are the accepted residual risk of choosing
this material -- deliberate, not overlooked.

**Stat panels are glass, and the cost is accepted.** An earlier pass stripped their
filter on the argument that nothing slides behind a panel in flow, so the blur bought
nothing. That is wrong about what the blur is for: behind them is the aurora, and
blurring and saturating a wide saturated field is what gives the body depth and
colour a flat translucent fill cannot fake. Owner's decision, 2026-08-20: glass.
The radius is held at 22px rather than the chrome's 40px, and the aurora is strong
enough at mid-page for the panes to have something to refract. `backdrop-filter` is
charged per surface, not per radius, so the price is the panel COUNT: measured on
/vault with `scripts/verify/scroll-cost.mjs` under swiftshader (CPU raster, so
pessimistic against real GPUs), 55 wheel steps cost 1124ms wall with 5 dropped frames
against a no-blur floor of 1007ms and 1. Re-measure before adding panels to a
scrolling page, and keep the fallback body below in step.

For a modal this is not a loss of glass, it is a relocation of it: the panel
occludes and the BACKDROP carries the frost, so the whole page behind goes soft
instead of the panel going see-through. That is also the robust arrangement: if
the engine drops the filter, the worst case is a plain dim, not a readable page
under the dialog.

Dropdowns, popovers, tooltips, sheets and the vaul drawer are on SOLID tokens
(`--popover`, `--background`) and must stay that way.

## 7. Motion

- Micro-interactions: 150 to 200ms ease-out (hover lifts, chip swaps).
- Price tick: background flash `--long`/`--short` at 12% alpha, 300ms, then neutral.
- Panels/pages: 200ms fade/slide-up on mount, no exit theatrics, nothing above 250ms.
- Chart: `series.update()` per tick (never re-setData), lightweight-charts native pan.
- Live candle motion: the active bar TRAVELS to each real tick (80-220ms adaptive,
  ease-out cubic, retargetable mid-flight, zero overshoot); candle endpoint, price
  line and axis label move as one system. Truth is immediate everywhere (header
  quote, ticket use authoritative data only); animation is pixels, never market
  observations. Historical bars never animate. Reduced motion: instant updates.
- `prefers-reduced-motion`: all flashes and transitions off.

## 8. Layout specs

### /trade/:symbol (desktop ≥1024)
```
┌ top nav (glass, h-14) ─────────────────────────────────────┐
├ instrument strip: [symbol switcher ▾] mark(mono,lg) index  │
│  24h% · funding/hr · OI L/S · vol · [regime] [cap chip ⓘ]  │
├──────────────────────────────┬─ ticket (w-[340px]) ────────┤
│ chart panel (flex-1)         │ Long | Short segment        │
│  interval chips 1m…1d        │ collateral (USD₮0)          │
│  candles (lightweight-charts)│ leverage slider 1..cap      │
│                              │ size preview · est entry    │
│                              │ est liq (formula) · fees    │
│                              │ [Open Long NVDA 5x] CTA     │
├ tabs: Positions | History ───┴─────────────────────────────┤
│ positions table (mono, dense, live PnL, Close per row)     │
├ status bar (h-8, mono 11px) ───────────────────────────────┘
```
- Ticket est-liq preview MUST be the protocol's own law, never a lookalike:
  `estLiqPrice`, which delegates to `@midnat/protocol-math` (the same
  function the API, the Scenario Engine and the liquidation keeper run), fed
  with the market's DEPLOYED `maintenanceMarginBps`. No buffer constant, no
  second formula, no assumed maintenance margin. Label "Est. liq", and render
  the null placeholder when it returns null rather than a fabricated 0.00.
- **The null placeholder is `--`, everywhere.** Every formatter and every cell
  that can hold nothing renders the same two characters. Not a bare `-`, which
  reads as a minus sign in a column of numbers, and never an em or en dash.
  Mixed placeholders make one screen look like two products.
- Fees line: "Trading fee 0.00 USD₮0". Never hide cost lines, and never label a
  real cost line as a demo.
- HALTED regime: CTA disabled with reason; WEEKEND/AFTER_HOURS trade normally
  (that IS the product) with cap chip explaining reduced leverage.
- <lg: stack vertically chart → ticket → positions; instrument strip scrolls sideways.

### /vault
Stat hero (TVL, 7d APR, utilization %, capacity) as 4 solid cards + utilization
progress + 30d PnL + "How the vault works" explainer (3 quiet steps). No charts faked.

### /portfolio
No session → centered empty state + connect CTA. With session: summary row (collateral
deployed, unrealized PnL, open count), open positions table, closed/liquidated history
table (exit price, realized PnL, LIQUIDATED badge in `--short`).

### /
Redirects to /trade (default symbol NVDA).

## 9. Component specs

**Wallet connect (on-chain, V2):** one global ConnectSurface mounted in App. It is a
desktop glass Dialog (~440px) and a mobile bottom sheet (vaul) under 768px. Opened only by explicit
user intent via `requestConnect(intent)`: GENERAL (navbar), OPEN_ORDER (ticket CTA
"Connect to trade"), VIEW_ACCOUNT (positions/portfolio empty states). It never
auto-fires `eth_requestAccounts`; silent resume happens only through `eth_accounts`
at boot. Wallet rows come from EIP-6963 discovery (rdns) with legacy
`window.okxwallet` / `isMetaMask` fallback: OKX Wallet first, MetaMask, then other
announced providers in a generic slot. Installed rows read "Ready"; not-installed
desktop rows carry an Install link (official page, never a claim like "Detected in
this browser"); not-installed mobile rows are universal-link handoffs that reopen
this dapp inside the wallet app and come back with `?connect=<wallet>` preselected
(sessionStorage, 10 min TTL). No QR pairing: WalletConnect is deferred (cloud
projectId + relay + SDK weight), a documented loss for desktop-to-phone pairing.

Motion law: dialog enters in 190ms ease-out (fade + 10px rise + scale 0.985 -> 1),
exits in 130ms; overlay fades 150/120ms; wallet rows never stagger. Backdrop per
desk: light desks hsl(210 18% 12% / 0.32) + 8px blur, dark desks black/55 + 10px
blur. The veils stay deliberately light, because the terminal is meant to stay
present behind the dialog, so the frost, not the dim, is what stops the page
reading as content; the dialog's own fill is what actually occludes. `prefers-reduced-motion` disables all of it (`animation: none; opacity: 1`).
The old 320ms long-tail curve + staggered row reveal read as a "morph from the
clicked button". Never reintroduce either.

Flow states (pure reducer, `src/lib/wallet/wallet-machine.ts`): select -> waiting
(Continue in wallet, cancellable) -> checking -> switch prompt (X Layer testnet,
4902-aware add-then-switch) -> success (auto-close ~850ms) | rejected | failed.
RPC codes map to honest copy: 4001 rejected, -32002 already pending in wallet, 4902
chain missing, -32603 internal. Outside-click is blocked while an attempt is busy;
Escape cancels the attempt. A rejected or cancelled switch-wallet attempt restores
the previous connection from a fallback snapshot, so the navbar chip never lies
during an attempt.

Session truth: the address lives only in wallet state (live `eth_accounts` reality).
Storage key `midnat.wallet.v3` remembers the last wallet id ONLY, never an address;
legacy `midnat.wallet` / `midnat.wallet.v2` keys are purged at boot. Disconnect
fires best-effort `wallet_revokePermissions` so the next connect genuinely
re-prompts. `accountsChanged` [] disconnects, an account swap rebinds silently,
`chainChanged` toggles READY/WRONG_NETWORK. Connected chip: green dot on X Layer
testnet, warn dot + "Wrong network" tag otherwise; dropdown = account header (wallet
name + full mono address + network row), Switch to X Layer Testnet (when wrong),
Copy address, View on explorer, Portfolio, Switch wallet, Disconnect. On mobile the
chip opens an account sheet (vaul) with the same actions and an explicit X close.

**Toasts (sonner, bottom-right):** glass, icon + title + one detail line + optional
action. Success: "Long NVDA opened · $500 at 5x · entry 182.40" + "View" → portfolio.
Error: server reason + next step. Duration 5s, max 3 visible, newest on top.

**Freshness dot:** LIVE (green dot) <6s · STALE (amber, dims parent numbers) ≥6s ·
RECONNECTING (pulsing amber) on refetch error. Uses TanStack `dataUpdatedAt`/`status`.

**Regime chip:** LIVE `--long` dot · AFTER_HOURS `--warn` · WEEKEND `--primary` ·
HALTED `--halted` filled. Tooltip: engine headline + next transition countdown.

**Cap chip:** "12x max" + info tooltip with engine's one-line reason (from
`/market-state` leverageCaps). When cap < requested slider value, slider clamps and
explains.

**Order CTA states:** disconnected → "Connect wallet"; idle → "Open Long NVDA 5x"
(explicit verb + consequence); pending → spinner "Submitting order…" (button locked);
error → inline red line under CTA with server reason. Never a bare "Confirm".

**Close flow:** row button "Close" → popover confirm "Close LONG NVDA $500? Realizes
PnL at mark." → pending → toast with realized PnL. Popover, not modal.

## 10. Density and spacing

Density 8/10. Panel padding 12 to 16px, table rows h-9 (36px), gutters 8 to 12px, section
gaps 16 to 24px, radius 10px (cards) / 8px (inputs/chips) / 6px (table chips). Hairline
borders everywhere, shadows only on floating glass layers (soft, 1 layer, never glow).

## 11. Accessibility

WCAG 2.2 AA both themes. Focus rings `--ring` 2px visible on every interactive. All
interactive + data elements carry `data-testid` per repo convention. Color never the
only signal: side chips say LONG/SHORT in text, PnL carries +/− sign, regime chips
carry labels. Keyboard: ticket fully tabbable, Esc closes modal/popovers.

## Order types (Market | Limit)

Market orders execute immediately against the 24/7 mark; they obey the
current breathing cap and are refused during halts. Limit orders rest with
the keeper: they may use leverage up to the LIVE ceiling and fill only when
(a) mark crosses the limit price, (b) the current breathing cap allows the
order's leverage, and (c) the market is not halted. Placement is allowed in
every regime; the ticket says so instead of pretending otherwise. The Orders
tab is part of the record: OPEN rests, FILLED links to a position, CANCELLED
stays visible. Fill echoes arrive as toasts, never as optimistic UI.

## 12. Context layer and risk intelligence

The stock perp story, made visible. A stock perp is not a crypto perp with a
stock logo; the terminal says so with data.

Instrument strip gains two segments at >= 1180px viewport (hidden below; the
market info card carries the same facts on compact): UNDERLYING with session
state plus countdown ("Closed · opens 2d 3h"), and SINCE CASH CLOSE with the
last completed US cash session close price (muted) plus the signed move since
that close (long/short color). Data contract: Market.cashClose is read from
the engine's own 1m candle at the last LIVE exit, so chart, mark and cash
close always agree; market-state carries underlying {state, changesAt}
derived from the regime clock. A tooltip explains the metric in one sentence.
It is never called "premium".

Ticket consequences readout gains two rows between liq distance and fee:
"5% adverse move" (the loss at a 5% move against the position, short color)
and "Est. funding / 24h" (signed daily carry at the current hourly rate,
longs pay when the rate is positive; magnitudes under a cent print as
"~ $0.00" muted). Both are estimates and must read like estimates.

Portfolio gains a Risk section (panel-risk-center) whenever positions are
open: exposure split (gross, long, short in side colors), a liquidation
ladder sorted nearest first reusing the ticket's rail grammar (50% scale,
amber under 10%, printed pct stays the accessible truth), and a three
scenario stress test (equities down 2/5/10%) where estimated PnL is pure
arithmetic (longs lose, shorts gain) and at-risk counts longs whose ladder
distance sits inside the move. Footer microcopy labels everything as
estimates at current marks. No prediction, no margin-health invention beyond
what the engine models.

## 13. Midnat Intelligence surfaces (V3 closure)

One law above all: deterministic facts and model words never mix unlabeled,
no AI surface may resize the terminal (P0.3), and **there is never a naked
"Current"**: every freshness word carries the age of the read it describes
("Current · analyzed 32s ago", "Outdated · analyzed 4m ago"). The age tick
is an isolated leaf (`AnalyzedAgo` in `intelligence/bits.tsx`) so a 1s clock
never re-renders a chart.

### 13.1 One Inspector

There is exactly **one** Intelligence surface: the shared Inspector. No
separate chatbot window, no order-analysis modal, no oracle popup, no
scenario window. Every door (the conditions rail, the order card, the
position sheet, the orb) opens that same component with a different tab
preselected.

- **Expanded**: right-side `Sheet`, `sm:max-w-[400px]`, no close button of
  its own. Its scrim is deliberately light (`bg-background/50
  backdrop-blur-[1px]`): the chart must stay legible behind it, but it stays
  a modal so Escape, focus trap and focus return come for free.
- **Compact**: vaul `Drawer` at `h-[96dvh]` with a context header, scrollable
  body, sticky composer, keyboard-safe, no horizontal overflow at 320.
- The header always states context: "MIDNAT Intelligence / NVDA · MARKET",
  "NVDA · ORDER", "Position #12 / POSITION".

### 13.2 Tabs are subjects, not features

`InspectorTab` is an alias of `AskMode`: MARKET | ORDER | POSITION |
PORTFOLIO | REFERENCE | VERIFY. A page shows only the subjects it owns.

**POSITION replaces ORDER in the trade strip while a position is the
subject**: four tabs, never five, because a five-column grid overflows at
320px. Leaving POSITION clears the subject and ORDER returns. The subject is
stored as a **position id, never as a position object**: an object would
freeze the mark price at the moment of the tap, and the Inspector would
narrate a price that no longer exists.

### 13.3 Refresh is not Ask (§39)

- Order edits -> the read goes OUTDATED and refetches itself.
- The world moved -> the read goes OUTDATED and **waits for the user**:
  "Refresh analysis" takes a new snapshot. A refresh never mutates an old
  snapshot; stamps are immutable.
- An Ask that fails says "Try again". Order intelligence says "Refresh
  analysis". They are different words because they are different acts.

### 13.4 Bodies

- **MARKET**: MARKET READ / WHAT CHANGED / MARKET STRUCTURE / EXECUTION /
  NEXT / REFERENCE. EXECUTION prints only what the server sent
  (ORDERLY | ELEVATED | RESTRICTED | UNAVAILABLE); NEXT is deterministic
  only. WHAT CHANGED follows the honesty ladder: real transitions when they
  exist, "Change tracking started 8m ago..." when the window is younger than
  the question, "Recent change history unavailable." when history is null.
- **ORDER**: ORDER READ / STRUCTURE / EXECUTION / MARKET CONTEXT /
  SENSITIVITY. It never re-narrates facts the ticket already shows.
- **POSITION** (§19) and **PORTFOLIO** (§20) are deterministic rows.
  PORTFOLIO is tri-state (LOADING / UNAVAILABLE / READY) and **renders
  no money at all unless READY**, because "$0.00" is a lie when the truth is
  "not loaded".
- **REFERENCE** (§21) and **VERIFY** (§22): three default rows plus "View
  proof". No raw hashes on the default surface.

### 13.5 The order card (§18)

Label, status with its age, a one-line read, and, only when there is
something to act on, a two-button footer: "↻ Refresh" and "Ask". When
outdated it adds one line of cause: "The market or order changed since this
read."

### 13.6 The orb (§43-§47)

40-44px, the seam mark inside a quiet disc. Never a PFP, robot, support
bubble, avatar, headset or glowing brain; it must read as MIDNAT
infrastructure. `aria-label="Ask MIDNAT"`.

**It lives in the sticky header at every width.** This is a layout
derivation, not a preference. On desktop §45 forbids covering the Long/Short
CTA, the price axis, the chart body and its drawings, the bottom panel, the
position controls and the order ticket, which is every floating corner the
terminal has. On compact, a floating orb above the dock was built, screen-
shotted, and rejected: it sat on top of live market numbers in the info
card, and MIDNAT does not cover a number with a button. The header is sticky
at every width, so one position serves both form factors and the trader
always knows where the door is. On Trade compact the full-width intelligence
rail stays the thumb-reachable door; the orb is the global one.

Below 360px the wordmark drops to the seam mark alone so the orb, the theme
toggle and the wallet CTA all fit without clipping.

**Attention is deterministic-only** (§46). The badge is driven by
`useGetIntelligenceChanges` head-vs-watermark, polled at 60s, with the
watermark at module scope so every orb instance agrees. First sight adopts
the current head, so startup never false-badges. The door carries an
optional `symbol` and the badge only watches the market the user is actually
looking at; a page with no single subject omits it and the orb stays silent.
No idle pulse, ever.

### 13.7 Composer focus follows intent, not opening

`composerFocusNonce` is never raised just because the Inspector opened. It
is raised only by controls whose meaning is "I want to ask":

- the orb (`aria-label="Ask MIDNAT"`) focuses;
- a button labelled **Ask** on the order card or the position sheet --
  focuses;
- the conditions rail, the order card headline, and a tab change do **not**
  focus.

The distinction is the user's stated intent. Someone who clicked a
one-line read wants to read it; on a phone, raising the keyboard would
cover the very thing they opened.

### 13.7a Focus return (§51)

The Inspector captures its opener by element identity when it opens and
restores focus by hand through `onCloseAutoFocus`, taking the job away from
Radix. Radix captures an anchor at mount and falls back to `<body>` if that
anchor is ever replaced, and this page re-renders under an open Inspector
on every poll. A keyboard user must land back on the control they left
from, on Escape, on X and on back.

### 13.8 Apply to ticket (§35-§36)

Apply revalidates **at click time**, not at suggestion time; drift is
explained in a toast. It populates ticket controls only, never submits, and
refuses a draft for a different symbol.

### 13.9 Purged (§41-§42)

Removed with no replacement: confidence percentages, "Primary Risk", forced
"Watch" items, "Fair Value", "Hold Band", "AI confidence", "Run Again",
naked "Current", verbose Order Facts, raw hashes on default surfaces, and
risk-centric labels.

### 13.10 Language law

Guardrails validate language, symbol isolation and numeric consistency
against telemetry; any violation replaces the words with deterministic copy
and says so. Numbers in AI sentences must exist in the fact pack; the model
never invents a number the engine cannot defend. The model name appears in
the Inspector only.
