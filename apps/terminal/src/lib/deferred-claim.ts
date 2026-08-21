/**
 * The display law for a wallet's unpaid deferred claim.
 *
 * A deferred claim is a settled payout the clearing house owes a trader but
 * the vault had no cash to fund when the position closed (MidnatClearingHouse
 * §13.9). It is a realized debt of the vault, senior to LP equity, collectable
 * with claimDeferredPayout() once cash returns.
 *
 * This law mirrors the contract's own preconditions, in the contract's order,
 * and reads all three from chain rather than modelling any of them:
 *
 *   1. unpaidClaimE6 -- the total the CALLER is still owed. Zero reverts
 *      NothingToClaim, so this surface renders nothing at all.
 *
 *   2. globalMode -- claimDeferredPayout() reverts Halted() when the protocol
 *      is halted, BEFORE it looks at cash or at the queue. A halted protocol
 *      with a full vault is not collectable, and saying "ready to collect"
 *      there is a promise the contract refuses.
 *
 *   3. vaultCashE6 -- the collateral the vault physically holds. This is the
 *      quantity the clearing house divides down in _processClaims before
 *      paying the queue, and claimDeferredPayout() reverts NoVaultCash only
 *      when that pass pays nobody.
 *
 * WHY NOT FREE LIQUIDITY: free liquidity is the LP withdrawal cap. It is
 * min(NAV - requiredBacking, cash - totalUnpaidClaim), so it subtracts the
 * whole unpaid queue from cash and subtracts the backing that open interest
 * requires from NAV. Both subtractions are correct for an LP and wrong for a
 * claimant: a vault holding exactly what the queue is owed, or a vault whose
 * NAV is fully committed as backing, reports zero free liquidity while
 * _processClaims can still pay. Gating collection on free liquidity therefore
 * tells a trader "no cash yet" about money they could take right now, which
 * is the one thing this surface must never do.
 *
 * WHY UNKNOWN IS ITS OWN STATE: when the protocol read fails there is no cash
 * figure and no mode. Folding that into "the vault has no cash" states a fact
 * the app does not have. Unknown is shown as unknown.
 *
 * The claim is paid oldest-first: older queue entries are settled before the
 * caller's, so even when payable a single collect may pay less than the full
 * amount, or nothing this round if seniors consume the cash. That is stated in
 * the copy rather than hidden, and the on-chain simulation is what ultimately
 * gates the send.
 */
import { MODE_HALTED } from '@midnat/protocol-client';

export type ClaimStatus = 'hidden' | 'payable' | 'awaiting-cash' | 'halted' | 'unknown';

export interface ClaimDisplay {
  readonly status: ClaimStatus;
  /** The caller's outstanding claim in E6 units; 0n when hidden. */
  readonly amountE6: bigint;
}

/** The chain facts the display law consults, null when the read failed. */
export interface ClaimChainState {
  /** The collateral the vault physically holds (VaultState.cashE6). */
  readonly vaultCashE6: bigint | null;
  /** The clearing house's global mode; MODE_HALTED refuses every claim. */
  readonly globalMode: number | null;
}

/**
 * Decides how a deferred claim shows, from the chain figures alone.
 *
 * @param unpaidClaimE6  what the caller is still owed (AccountState).
 * @param chain  vault cash and global mode; either null when the protocol
 *        state could not be read, in which case payability is unknown and the
 *        claim is never promised as collectable.
 */
export function claimDisplay(
  unpaidClaimE6: bigint,
  chain: ClaimChainState,
): ClaimDisplay {
  if (unpaidClaimE6 <= 0n) return { status: 'hidden', amountE6: 0n };
  // The contract's order: Halted() is checked before the queue is touched.
  if (chain.globalMode === MODE_HALTED) return { status: 'halted', amountE6: unpaidClaimE6 };
  if (chain.globalMode === null || chain.vaultCashE6 === null) {
    return { status: 'unknown', amountE6: unpaidClaimE6 };
  }
  const status = chain.vaultCashE6 > 0n ? 'payable' : 'awaiting-cash';
  return { status, amountE6: unpaidClaimE6 };
}
