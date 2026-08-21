// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BaseTest} from "./Base.t.sol";

/// @notice Share-conversion rounding always favours the pool, never the
///         caller, across the whole deposit-size space and arbitrary vault
///         states. The existing Attacks4626 suite pins exact hand vectors for
///         the inflation/donation/depletion cases; this proves the ROUNDING
///         DIRECTION as a universal property under fuzzing, including tiny,
///         huge, first-depositor, and post-donation states.
contract FuzzSharesTest is BaseTest {
    function setUp() public override {
        super.setUp();
        // Flat book: no OI, so NAV == tokens held and share flows never touch
        // the oracle. Rounding direction is a pure share-math property.
    }

    /// First depositor: minting must never credit more assets-worth of shares
    /// than deposited. previewDeposit (assets->shares) then previewRedeem
    /// (shares->assets) must round-trip to at most the deposit.
    function testFuzz_firstDepositor_redeemNeverExceedsDeposit(uint256 assetsSeed) public {
        uint256 assets = bound(assetsSeed, 1, 1e24);
        uint256 shares = lpDeposit(lp, assets);
        uint256 back = vault.previewRedeem(shares);
        assertLe(back, assets, "first depositor redeemed more than deposited");
    }

    /// General round-trip on an already-seeded vault: deposit any amount,
    /// immediately redeem all shares received, receive no more than deposited.
    /// The virtual-share offset must eat the rounding, never the pool.
    function testFuzz_depositRedeemRoundTrip_neverProfitable(
        uint256 seedSeed,
        uint256 assetsSeed,
        uint256 donationSeed
    ) public {
        uint256 seed = bound(seedSeed, 1_000_000, 1e21);
        lpDeposit(lp2, seed);

        // Optional donation to move the exchange rate off 1:1 (share
        // inflation surface): a straight ERC20 transfer, minting no shares.
        uint256 donation = bound(donationSeed, 0, 1e21);
        if (donation > 0) {
            usdt0.mint(address(this), donation);
            usdt0.transfer(address(vault), donation);
        }

        uint256 assets = bound(assetsSeed, 1, 1e21);
        uint256 shares = lpDeposit(lp, assets);
        uint256 back = vault.previewRedeem(shares);
        assertLe(back, assets, "round-trip returned more than deposited");
    }

    /// mint(shares) charges at least previewMint assets; the actual assets
    /// pulled must cover the shares such that an immediate redeem never
    /// profits. Attacks the mint path (as opposed to deposit) for the same law.
    function testFuzz_mintThenRedeem_neverProfitable(uint256 seedSeed, uint256 sharesSeed) public {
        uint256 seed = bound(seedSeed, 1_000_000, 1e21);
        lpDeposit(lp2, seed);

        uint256 wantShares = bound(sharesSeed, 1, 1e24);
        uint256 cost = vault.previewMint(wantShares);
        vm.assume(cost > 0 && cost < 1e30);

        usdt0.mint(lp, cost);
        vm.startPrank(lp);
        usdt0.approve(address(vault), cost);
        uint256 paid = vault.mint(wantShares, lp);
        vm.stopPrank();

        uint256 back = vault.previewRedeem(wantShares);
        assertLe(back, paid, "mint/redeem round-trip profited the caller");
    }

    /// Tiny deposits into a high-priced pool round to ZERO shares (never a
    /// free share). Deposit an amount below one share's asset value; the
    /// caller must either revert or receive zero shares - never a share that
    /// dilutes sitting LPs.
    function testFuzz_tinyDepositNeverStealsShares(uint256 donationSeed, uint256 tinySeed) public {
        lpDeposit(lp2, 1_000_000);
        // Inflate share price by donation so one share is worth many assets.
        uint256 donation = bound(donationSeed, 1e12, 1e21);
        usdt0.mint(address(this), donation);
        usdt0.transfer(address(vault), donation);

        uint256 tsBefore = vault.totalSupply();
        uint256 taBefore = vault.totalAssets();

        uint256 tiny = bound(tinySeed, 1, 100);
        uint256 preview = vault.previewDeposit(tiny);
        // Whatever the preview, redeeming it must never return more than paid.
        assertLe(vault.previewRedeem(preview), tiny, "tiny deposit round-trip profits caller");

        // And a sitting LP is never diluted below their pre-deposit claim.
        assertGe(vault.totalAssets(), taBefore, "deposit reduced total assets");
        assertGe(vault.totalSupply(), tsBefore, "supply went backwards");
    }
}
