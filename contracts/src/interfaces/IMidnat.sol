// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Legacy read interface retained for historical v1 anchor records
///         (X Layer Testnet: 0xD2D95fC530b579ae63Ea1E16c8a247a611859Cdb).
///         The current canonical deployment uses the v2 threshold anchor.
interface IMidnatOracleAnchor {
    struct Anchored {
        uint256 price; // 1e8 fixed point
        uint256 confidenceBps;
        uint256 timestamp; // unix seconds, signer clock
        uint256 anchoredAt; // block timestamp when accepted
    }

    function latestFor(string calldata symbol) external view returns (Anchored memory);
}

/// @notice The vault surface the clearing house needs: paying out settlement
///         amounts that exceed a position's posted collateral (trader profit,
///         funding receivable). Token units.
interface IMidnatVaultSettlement {
    function settleToClearingHouse(uint256 amountTokens) external;
}

/// @notice The ring-fenced insurance fund surface the clearing house needs.
///         The fund holds the SAME collateral token and covers vault
///         shortfalls at settlement/liquidation before any bad debt or
///         deferred senior claim is booked. Token units.
interface IMidnatInsuranceCover {
    /// @return The collateral token held by the insurance fund.
    function collateralToken() external view returns (address);

    /// @notice Draw up to `amountE6` (whole micro units) into the clearing
    ///         house to cover a winning-settlement or deferred-claim payout
    ///         shortfall. Callable only by the wired clearing house. Never
    ///         reverts on insufficiency; returns the exact E6 covered.
    /// @return coveredE6 the E6 amount actually transferred to the clearing house.
    function coverToClearingHouse(uint256 amountE6) external returns (uint256 coveredE6);

    /// @notice Cover an underwater shortfall of `shortfallE6` (whole micro
    ///         units) directly into the wired vault, recording the uncovered
    ///         remainder as vault bad debt inside the fund. Clearing house
    ///         only. Never reverts on insufficiency.
    /// @return coveredE6 the E6 amount actually paid into the vault.
    function coverShortfall(uint256 shortfallE6) external returns (uint256 coveredE6);

    /// @return Current reserve of the fund in token units.
    function balance() external view returns (uint256);

    /// @return Realized vault bad debt (E6) owned and serviced by the fund.
    function totalBadDebtE6() external view returns (uint256);
}

/// @notice Independent release-review authorization boundary. The launch
///         authority cannot approve its own digest; it may activate only a
///         digest this separate contract has already approved.
interface IMidnatReviewGate {
    function isReviewApproved(bytes32 reviewDigest) external view returns (bool);
}

/// @notice The clearing-house surface the vault needs to price NAV and to
///         bound LP withdrawals so open interest never loses its backing.
interface IMidnatClearingHouseNav {
    /// @return True only after the launch authority has bound activation to a
    ///         reviewed source digest. Vault deposits stay closed until then.
    function launchEnabled() external view returns (bool);

    /// @return Sum over all open positions of (pnl - fundingOwed), E6.
    ///         Positive means traders are net in profit (a vault liability).
    ///         Reverts with StalePrice if any symbol with open interest has no
    ///         fresh anchored price.
    function netTraderPnlMinusFundingE6() external view returns (int256);

    /// @return Capital (E6) the vault must retain to back current total open
    ///         interest under the global OI factor. Zero when OI is zero.
    function requiredBackingE6() external view returns (uint256);

    /// @return Settled trader payouts (E6) the vault owed but had no cash to
    ///         fund. A realized vault debt, senior to LP equity: it is
    ///         subtracted from NAV and reserved out of LP-withdrawable cash.
    ///         Never reverts.
    function totalUnpaidClaimE6() external view returns (uint256);
}
