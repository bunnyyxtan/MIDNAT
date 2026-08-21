/**
 * Drift gate: the committed ABIs must be exactly what the deployed sources
 * compile to.
 *
 * A hand edited ABI is how a client starts encoding a call the contract does
 * not have, or stops decoding an error the contract does throw, and neither
 * failure is visible until a user loses a transaction to it. This test
 * regenerates the module from the Foundry build and fails on any difference.
 *
 * It SKIPS, loudly, when the Foundry output is absent (out/ is gitignored, so
 * a fresh clone has no artifacts until forge build runs). It never passes
 * silently on missing input.
 */
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { buildAbiModule } from '../scripts/gen-abi.mjs';
import {
  clearingHouseAbi,
  erc20Abi,
  insuranceFundAbi,
  oracleAnchorAbi,
  oracleAnchorV2Abi,
  reviewGateAbi,
  vaultAbi,
} from './abi.generated';

const forgeOutPath = new URL('../../protocol/out/MidnatClearingHouse.sol/MidnatClearingHouse.json', import.meta.url);
const hasForgeOutput = existsSync(forgeOutPath);

describe('generated ABIs', () => {
  it.runIf(hasForgeOutput)('match a fresh generation from the Foundry build', () => {
    const regenerated = buildAbiModule();
    const committed = readFileSync(new URL('./abi.generated.ts', import.meta.url), 'utf8');
    expect(regenerated).toBe(committed);
  });

  it.skipIf(hasForgeOutput)('needs `pnpm --filter @midnat/contracts run forge:build` to verify drift', () => {
    expect(hasForgeOutput).toBe(false);
  });

  it('expose the entry points the app depends on', () => {
    const names = (abi: readonly { type: string; name?: string }[]) =>
      new Set(abi.filter((e) => e.type === 'function').map((e) => e.name));

    const ch = names(clearingHouseAbi);
    for (const fn of [
      'openPosition',
      'closePosition',
      'deposit',
      'withdraw',
      'quoteExec',
      'availableE6',
      'positionIdsOf',
      'getPosition',
      'getMarket',
      'getAgg',
      'equityE6',
      'liquidationPriceE8',
      'fundingOwedE6',
      'claimDeferredPayout',
    ]) {
      expect(ch, `clearing house is missing ${fn}`).toContain(fn);
    }

    const vault = names(vaultAbi);
    for (const fn of ['deposit', 'withdraw', 'totalAssets', 'freeLiquidity', 'convertToAssets', 'maxWithdraw']) {
      expect(vault, `vault is missing ${fn}`).toContain(fn);
    }

    expect(names(erc20Abi)).toContain('approve');
    expect(names(oracleAnchorAbi)).toContain('latestFor');
    expect(names(oracleAnchorV2Abi)).toContain('latestFor');
    expect(names(oracleAnchorV2Abi)).toContain('signerSetHash');
    expect(names(insuranceFundAbi)).toContain('totalBadDebtE6');
    expect(names(reviewGateAbi)).toContain('isReviewApproved');
  });

  it('carry the custom errors the product turns into copy', () => {
    const errors = new Set(clearingHouseAbi.filter((e) => e.type === 'error').map((e) => e.name));
    for (const name of [
      'CapacityExceeded',
      'SlippageExceeded',
      'InsufficientAvailable',
      'StalePrice',
      'BadConfidence',
      'BelowMinCollateral',
      'BelowMinSize',
      'LeverageTooHigh',
      'OpenNotAllowed',
      'Halted',
      'Expired',
    ]) {
      expect(errors, `clearing house ABI is missing error ${name}`).toContain(name);
    }
  });
});
