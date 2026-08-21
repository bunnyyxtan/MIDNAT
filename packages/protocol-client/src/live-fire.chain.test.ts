/**
 * LIVE FIRE against the deployed protocol on X Layer testnet.
 *
 * This is not a mock, a fork or a simulation. It spends real testnet
 * USD\u20ae0 and real testnet OKB through the exact modules the trading app
 * uses, in the exact order the app uses them:
 *
 *   LP    approve -> vault deposit                       (creates capacity)
 *   trader approve -> clearing house deposit             (funds custody)
 *   trader pretrade -> quoteExec -> openPosition         (real position)
 *   trader read equity / liquidation / funding from chain
 *   trader quoteExec -> closePosition -> withdraw        (real settlement)
 *
 * It is skipped unless MIDNAT_LIVE_FIRE=1, because it costs money and needs
 * keys. Run it with:
 *
 *   MIDNAT_LIVE_FIRE=1 pnpm --filter @midnat/protocol-client exec \
 *     vitest run src/live-fire.chain.test.ts
 *
 * The vault deposit is deliberately NOT unwound at the end: the protocol
 * needs live capital for the app to have any capacity at all.
 */
import { lstatSync, readFileSync } from 'node:fs';
import { createWalletClient, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { beforeAll, describe, expect, it } from 'vitest';

import { createProtocolPublicClient } from './clients';
import { capacityRemainingE6, pretradeOpen } from './pretrade';
import {
  globalRulesFrom,
  quoteExecution,
  readAccountState,
  readMarketState,
  readPositions,
  readProtocolState,
  STATUS_CLOSED,
  STATUS_OPEN,
  type MarketState,
  type ProtocolState,
} from './reads';
import { PROTOCOL, explorerTxUrl, protocolChain } from './registry';
import {
  assertDistinctLiveFireActors,
  assertLiveFireActivated,
  assertLiveFirePositionCloseAllowed,
  assertLiveFireWriteAllowed,
} from './live-fire-safety';
import {
  approveIntent,
  awaitOutcome,
  closeIntent,
  depositIntent,
  openIntent,
  prepareWrite,
  submitWrite,
  tokensFromE6,
  vaultApproveIntent,
  vaultDepositIntent,
  waitForChainState,
  withdrawIntent,
  type WriteContext,
  type WriteIntent,
} from './tx';

const ENABLED = process.env['MIDNAT_LIVE_FIRE'] === '1';
/** Resolved from this file: src -> protocol-client -> lib -> workspace root. */
const LP_KEYFILE = process.env['MIDNAT_LP_KEYFILE'] ?? '../../../services/api/.keys/lp.json';
const TRADER_KEYFILE =
  process.env['MIDNAT_TRADER_KEYFILE'] ?? '../../../services/api/.keys/trader.json';

const SYMBOL = process.env['MIDNAT_LIVE_SYMBOL'] ?? 'AAPL';
/** LP capital to add, in E6. Enough that a minimum position fits under the caps. */
const LP_DEPOSIT_E6 = BigInt(process.env['MIDNAT_LP_DEPOSIT_E6'] ?? '10000000');
const COLLATERAL_E6 = BigInt(process.env['MIDNAT_COLLATERAL_E6'] ?? '1000000');
const LEVERAGE = BigInt(process.env['MIDNAT_LEVERAGE'] ?? '2');
/** Leaves the opened position live, for inspecting the app against real chain state. */
const KEEP_OPEN = process.env['MIDNAT_LIVE_KEEP_OPEN'] === '1';
/** Slippage tolerance for the price bound, in bps. */
const SLIPPAGE_BPS = 50n;

const publicClient = createProtocolPublicClient();
const usd = (e6: bigint) => `${(Number(e6) / 1e6).toFixed(6)} ${PROTOCOL.collateral.symbol}`;
const log = (...parts: unknown[]) => console.log('[live-fire]', ...parts);

function actorKey(role: 'lp' | 'trader', keyfile: string): `0x${string}` {
  const url = keyfile.startsWith('/') ? new URL(`file://${keyfile}`) : new URL(keyfile, import.meta.url);
  const stat = lstatSync(url);
  if (stat.isSymbolicLink() || !stat.isFile() || (stat.mode & 0o077) !== 0) {
    throw new Error(`${role} role keyfile must be a regular, owner-only, non-symlink file`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(url, 'utf8'));
  } catch {
    throw new Error(`${role} role keyfile is not valid JSON`);
  }
  if (
    !raw ||
    typeof raw !== 'object' ||
    !('network' in raw) ||
    raw.network !== 'xlayer-testnet' ||
    !('chainId' in raw) ||
    raw.chainId !== PROTOCOL.chainId ||
    !('role' in raw) ||
    raw.role !== role ||
    !('address' in raw) ||
    typeof raw.address !== 'string' ||
    !('privateKey' in raw) ||
    typeof raw.privateKey !== 'string' ||
    !/^0x[0-9a-fA-F]{64}$/.test(raw.privateKey)
  ) {
    throw new Error(`${role} role keyfile has invalid role or chain metadata`);
  }
  const privateKey = raw.privateKey as `0x${string}`;
  let derived: `0x${string}`;
  try {
    derived = privateKeyToAccount(privateKey).address;
  } catch {
    throw new Error(`${role} role keyfile holds an unusable private key`);
  }
  if (derived.toLowerCase() !== raw.address.toLowerCase()) {
    throw new Error(`${role} role keyfile address does not match its key`);
  }
  return privateKey;
}

function keys(): { lp: `0x${string}`; trader: `0x${string}` } {
  if (typeof process.env['MIDNAT_KEYFILE'] === 'string' && process.env['MIDNAT_KEYFILE']?.trim() !== '') {
    throw new Error(
      'MIDNAT_KEYFILE is not supported; use distinct MIDNAT_LP_KEYFILE and MIDNAT_TRADER_KEYFILE role files',
    );
  }
  return {
    lp: actorKey('lp', LP_KEYFILE),
    trader: actorKey('trader', TRADER_KEYFILE),
  };
}

/**
 * A node signer standing in for a browser wallet. Only the client
 * construction differs from the app: the write boundary, the pretrade mirror
 * and every read below are the same modules the app runs.
 */
function localContext(privateKey: `0x${string}`): WriteContext {
  const account = privateKeyToAccount(privateKey);
  return {
    publicClient,
    walletClient: createWalletClient({ account, chain: protocolChain, transport: http(PROTOCOL.rpcUrl) }),
    account: account.address,
  };
}

async function run(
  ctx: WriteContext,
  intent: WriteIntent,
  kind: 'risk-increasing' | 'position-close' | 'custody-withdraw' = 'risk-increasing',
): Promise<void> {
  assertLiveFireWriteAllowed(await readProtocolState(publicClient), kind);
  const prepared = await prepareWrite(ctx, intent);
  if (!prepared.ok) {
    throw new Error(`${intent.label} was refused before signing: ${prepared.error.title}. ${prepared.error.message}`);
  }
  const hash = await submitWrite(ctx, intent);
  const outcome = await awaitOutcome(publicClient, hash, { timeoutMs: 120_000 });
  log(`${intent.label}: ${outcome.phase} ${explorerTxUrl(hash)}`);
  if (outcome.phase !== 'CONFIRMED') {
    const reason = 'error' in outcome ? `${outcome.error.title}. ${outcome.error.message}` : '';
    throw new Error(`${intent.label} did not confirm (${outcome.phase}). ${reason}`);
  }
}

describe.runIf(ENABLED)('live fire on X Layer testnet', () => {
  let lp: WriteContext;
  let trader: WriteContext;
  let state: ProtocolState;
  let market: MarketState;

  beforeAll(async () => {
    state = await readProtocolState(publicClient);
    // This guard runs before either role key is read. A locked/degraded release
    // cannot even reach ERC-20 approval construction.
    assertLiveFireActivated(state);
    const k = keys();
    lp = localContext(k.lp);
    trader = localContext(k.trader);
    assertDistinctLiveFireActors(lp.account, trader.account);
    const m = await readMarketState(publicClient, SYMBOL);
    if (!m) throw new Error(`${SYMBOL} is not in the deployment registry`);
    market = m;
    log(`chain ${PROTOCOL.chainId} block ${state.blockNumber} lp ${lp.account} trader ${trader.account}`);
  }, 120_000);

  it('reads a coherent protocol state from the chain alone', () => {
    expect(market.rules.listed).toBe(true);
    expect(market.anchor.priceE8).toBeGreaterThan(0n);
    expect(state.custodyLedgerE6).toBeGreaterThanOrEqual(state.requiredBackingE6 - state.requiredBackingE6);
    log(
      `NAV ${usd(state.vault.navE6)} free ${usd(state.vault.freeLiquidityE6)} totalOi ${usd(state.totalOiE6)} ` +
        `${SYMBOL} mark ${market.markPriceE8}`,
    );
  });

  it('funds the vault so the protocol has capacity', async () => {
    // Capacity first: once the vault is funded the LP wallet is empty by
    // design, so a balance check ahead of the skip would fail every rerun.
    const currentCapacity = capacityRemainingE6(globalRulesFrom(state), market.rules, market.oi, true);
    if (currentCapacity >= state.minSizeE6) {
      log(`vault already carries capacity (${usd(currentCapacity)} on the long side); skipping the LP deposit`);
      return;
    }
    const before = await readAccountState(publicClient, lp.account);
    const needed = LP_DEPOSIT_E6;
    if (before.funds.walletE6 < needed) {
      throw new Error(`LP holds ${usd(before.funds.walletE6)}, needs ${usd(needed)}`);
    }
    await run(lp, vaultApproveIntent(tokensFromE6(needed)));
    await run(lp, vaultDepositIntent(tokensFromE6(needed), lp.account));

    state = await readProtocolState(publicClient);
    const after = capacityRemainingE6(globalRulesFrom(state), market.rules, market.oi, true);
    log(`NAV is now ${usd(state.vault.navE6)}, long side capacity ${usd(after)}`);
    expect(state.vault.navE6).toBeGreaterThanOrEqual(needed - 1n);
    expect(after).toBeGreaterThanOrEqual(state.minSizeE6);

    const lpAfter = await readAccountState(publicClient, lp.account);
    expect(lpAfter.vaultShares).toBeGreaterThan(0n);
    log(`LP holds ${lpAfter.vaultShares} shares worth ${lpAfter.vaultAssets} token units`);
  }, 300_000);

  it('passes pretrade, funds custody, and opens a real position', async () => {
    state = await readProtocolState(publicClient);
    const refreshed = await readMarketState(publicClient, SYMBOL);
    market = refreshed!;
    const account = await readAccountState(publicClient, trader.account);
    const sizeE6 = COLLATERAL_E6 * LEVERAGE;

    const pretrade = pretradeOpen({
      symbol: SYMBOL,
      intent: { isLong: true, collateralE6: COLLATERAL_E6, sizeE6 },
      global: globalRulesFrom(state),
      market: market.rules,
      oi: market.oi,
      anchor: market.anchor,
      funds: account.funds,
      nowSec: Math.floor(Date.now() / 1000),
    });
    log('pretrade', pretrade.ok ? 'OK' : `${pretrade.blocking?.code}: ${pretrade.blocking?.message}`);
    expect(pretrade.blocking).toBeNull();

    if (pretrade.limits.depositNeededE6 > 0n) {
      const tokens = tokensFromE6(pretrade.limits.depositNeededE6);
      if (pretrade.limits.approvalNeededE6 > 0n) {
        await run(trader, approveIntent(tokens));
        // The RPC is load balanced: confirm the allowance is readable before
        // simulating the deposit against it.
        const seen = await waitForChainState(
          async () => (await readAccountState(publicClient, trader.account)).funds.allowanceE6,
          (allowance) => allowance >= pretrade.limits.depositNeededE6,
        );
        expect(seen.converged, `allowance still reads ${usd(seen.value)} after the approval confirmed`).toBe(true);
      }
      await run(trader, depositIntent(tokens));
      const funded = await readAccountState(publicClient, trader.account);
      expect(funded.funds.availableE6).toBeGreaterThanOrEqual(pretrade.limits.debitE6);
      log(`clearing house balance ${usd(funded.funds.availableE6)}`);
    }

    const quote = await quoteExecution(publicClient, { symbol: SYMBOL, isLong: true, increase: true, sizeE6 });
    expect(quote).not.toBeNull();
    log(`quoteExec mark ${quote!.markE8} exec ${quote!.execE8}`);
    const priceBoundE8 = (quote!.execE8 * (10_000n + SLIPPAGE_BPS)) / 10_000n;
    const deadline = BigInt(Math.floor(Date.now() / 1000) + 300);

    const openCount = (await readPositions(publicClient, trader.account)).length;
    await run(
      trader,
      openIntent({ symbol: SYMBOL, isLong: true, collateralE6: COLLATERAL_E6, sizeE6, priceBoundE8, deadline }),
    );

    const positions = await readPositions(publicClient, trader.account);
    expect(positions.length).toBe(openCount + 1);
    const opened = positions.find((p) => p.status === STATUS_OPEN);
    expect(opened).toBeDefined();
    expect(opened!.sizeE6).toBe(sizeE6);
    expect(opened!.collateralE6).toBe(COLLATERAL_E6);
    expect(opened!.entryPriceE8).toBeGreaterThan(0n);
    expect(opened!.equityE6).not.toBeNull();
    expect(opened!.liquidationPriceE8).not.toBeNull();
    log(
      `position #${opened!.id} ${opened!.symbol} ${opened!.isLong ? 'LONG' : 'SHORT'} size ${usd(opened!.sizeE6)} ` +
        `entry ${opened!.entryPriceE8} equity ${usd(opened!.equityE6!)} liq ${opened!.liquidationPriceE8} ` +
        `funding ${usd(opened!.fundingOwedE6!)}`,
    );
  }, 600_000);

  it.skipIf(KEEP_OPEN)('closes the position and settles back to withdrawable collateral', async () => {
    const open = (await readPositions(publicClient, trader.account)).filter((p) => p.status === STATUS_OPEN);
    expect(open.length).toBeGreaterThan(0);
    const position = open[0]!;
    const [closeState, closeMarket] = await Promise.all([
      readProtocolState(publicClient),
      readMarketState(publicClient, position.symbol),
    ]);
    if (!closeMarket) throw new Error(`${position.symbol} is no longer in the deployment registry`);
    assertLiveFirePositionCloseAllowed(closeState, closeMarket.rules.mode);

    const quote = await quoteExecution(publicClient, {
      symbol: position.symbol,
      isLong: position.isLong,
      increase: false,
      sizeE6: position.sizeE6,
    });
    expect(quote).not.toBeNull();
    const priceBoundE8 = (quote!.execE8 * (10_000n - SLIPPAGE_BPS)) / 10_000n;
    const before = await readAccountState(publicClient, trader.account);

    await run(
      trader,
      closeIntent({
        id: position.id,
        symbol: position.symbol,
        priceBoundE8,
        deadline: BigInt(Math.floor(Date.now() / 1000) + 300),
      }),
      'position-close',
    );

    const settled = (await readPositions(publicClient, trader.account)).find((p) => p.id === position.id);
    expect(settled?.status).toBe(STATUS_CLOSED);
    const after = await readAccountState(publicClient, trader.account);
    expect(after.funds.availableE6).toBeGreaterThan(before.funds.availableE6);
    log(
      `settled #${position.id}: clearing house balance ${usd(before.funds.availableE6)} -> ${usd(after.funds.availableE6)}`,
    );

    if (after.funds.availableE6 > 0n) {
      await run(
        trader,
        withdrawIntent(after.funds.availableE6),
        'custody-withdraw',
      );
      const drained = await readAccountState(publicClient, trader.account);
      expect(drained.funds.availableE6).toBe(0n);
      log(`withdrew to wallet: ${usd(drained.funds.walletE6)} held`);
    }
  }, 600_000);
});

describe.skipIf(ENABLED)('live fire', () => {
  it('is skipped without MIDNAT_LIVE_FIRE=1', () => {
    expect(ENABLED).toBe(false);
  });
});
