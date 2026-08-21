// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {MidnatVault} from "../src/MidnatVault.sol";
import {MidnatClearingHouse} from "../src/MidnatClearingHouse.sol";
import {MidnatOracleAnchor} from "../src/MidnatOracleAnchor.sol";
import {MidnatInsuranceFund} from "../src/MidnatInsuranceFund.sol";
import {MidnatReviewGate} from "../src/MidnatReviewGate.sol";
import {
    IMidnatOracleAnchor,
    IMidnatVaultSettlement,
    IMidnatInsuranceCover
} from "../src/interfaces/IMidnat.sol";
import {MockERC20, FeeOnTransferERC20} from "./mocks/MockERC20.sol";
import {BaseTest} from "./Base.t.sol";

/// @notice Decimal-boundary law (model \u00a73.4): conversion between token
///         units and internal E6 is exact or refused - never rounded. The
///         entire economic loop must produce IDENTICAL E6 numbers on a
///         6-decimal and an 18-decimal collateral.
contract Decimals18Test is BaseTest {
    uint256 internal constant SCALE = 1e12; // 18dp -> E6

    function setUp() public override {
        vm.warp(START_TS);
        oracleSigner = vm.addr(SIGNER_PK);
        lp = makeAddr("lp");
        lp2 = makeAddr("lp2");
        trader = makeAddr("trader");
        trader2 = makeAddr("trader2");
        keeper = makeAddr("keeper");

        usdt0 = new MockERC20("Wrapped 18dp", "W18", 18);
        anchor = new MidnatOracleAnchor(oracleSigner);
        vault = new MidnatVault(IERC20(address(usdt0)));
        insurance = new MidnatInsuranceFund(IERC20(address(usdt0)));
        address reviewAuthority = makeAddr("independent-reviewer");
        ch = new MidnatClearingHouse(
            IERC20(address(usdt0)),
            IMidnatOracleAnchor(address(anchor)),
            IMidnatVaultSettlement(address(vault)),
            IMidnatInsuranceCover(address(insurance)),
            reviewAuthority,
            keeper,
            keeper,
            8000,
            100_000,
            1_000_000,
            address(this)
        );
        reviewGate = MidnatReviewGate(address(ch.reviewGate()));
        bytes32 reviewDigest = keccak256("decimals-test-reviewed-release");
        vm.prank(reviewAuthority);
        reviewGate.setReviewApproval(reviewDigest, true);
        ch.enableLaunch(reviewDigest);
        ch.setGlobalMode(ch.MODE_NORMAL());
        vault.wireClearingHouse(address(ch));
        insurance.wireClearingHouse(address(ch));
        insurance.wireVault(address(vault));
        symKey = keccak256(bytes(SYM));
        ch.listMarket(SYM, defaultParams());
        anchorPrice(SYM, START_PRICE_E8, 40, block.timestamp);
    }

    function _custody18Exact() internal view {
        assertEq(usdt0.balanceOf(address(ch)), ch.custodyLedgerE6() * SCALE, "custody at 18dp");
    }

    function test_deposit_exactConversion_and_dustRefused() public {
        usdt0.mint(trader, 10e18);
        vm.startPrank(trader);
        usdt0.approve(address(ch), type(uint256).max);

        ch.deposit(5_123_456 * SCALE); // 5.123456 units
        assertEq(ch.availableE6(trader), 5_123_456);

        // Sub-micro dust: refused, not rounded.
        vm.expectRevert(MidnatClearingHouse.DustAmount.selector);
        ch.deposit(SCALE + 1);
        vm.expectRevert(MidnatClearingHouse.DustAmount.selector);
        ch.deposit(999);

        // Withdraw round-trips exactly.
        ch.withdraw(5_123_456);
        vm.stopPrank();
        assertEq(usdt0.balanceOf(trader), 10e18);
        _custody18Exact();
    }

    /// The full vertical loop at 18 decimals reproduces the EXACT E6 hand
    /// vectors from the 6-decimal loop (payout 987_594, trader loss 14_006):
    /// internal economics are decimal-invariant.
    function test_verticalLoop_18dp_sameE6Vectors() public {
        usdt0.mint(lp, 10_000_000 * SCALE);
        vm.startPrank(lp);
        usdt0.approve(address(vault), type(uint256).max);
        uint256 shares = vault.deposit(10_000_000 * SCALE, lp);
        vm.stopPrank();

        usdt0.mint(trader, 2_000_000 * SCALE);
        vm.startPrank(trader);
        usdt0.approve(address(ch), type(uint256).max);
        ch.deposit(2_000_000 * SCALE);
        uint256 id = ch.openPosition(symKey, true, 1_000_000, 2_000_000, type(uint256).max, block.timestamp + 60);
        vm.stopPrank();

        MidnatClearingHouse.Position memory p = ch.getPosition(id);
        assertEq(p.entryPriceE8, 18_048_600_000, "same exec vector as 6dp");
        assertEq(p.unitsE6, 11_081, "same units vector as 6dp");
        _custody18Exact();

        vm.prank(trader);
        ch.closePosition(id, 0, block.timestamp + 60);
        assertEq(ch.availableE6(trader), 2_000_000 - 1_000_000 - 1_600 + 987_594, "same payout vector as 6dp");

        uint256 avail = ch.availableE6(trader);
        vm.prank(trader);
        ch.withdraw(avail);
        assertEq(usdt0.balanceOf(trader), (2_000_000 - 14_006) * SCALE, "trader loss 14_006 micro, exact in tokens");
        assertEq(usdt0.balanceOf(address(ch)), 0);
        _custody18Exact();

        vm.prank(lp);
        uint256 lpOut = vault.redeem(shares, lp, lp);
        assertGe(lpOut, (10_000_000 + 14_006 - 1) * SCALE - SCALE, "LP captures the gain at 18dp");
    }

    /// The cash-shortfall path is decimal-invariant too: the same E6 deferral
    /// vector as the 6dp suite, and the vault drains to EXACTLY zero tokens -
    /// the scale conversion strands no sub-micro residue on either side.
    function test_cashShortfall_18dp_sameE6Vector() public {
        usdt0.mint(lp, 10_000_000 * SCALE);
        vm.startPrank(lp);
        usdt0.approve(address(vault), type(uint256).max);
        vault.deposit(10_000_000 * SCALE, lp);
        vm.stopPrank();

        usdt0.mint(trader, 200_000 * SCALE);
        vm.startPrank(trader);
        usdt0.approve(address(ch), type(uint256).max);
        ch.deposit(200_000 * SCALE);
        uint256 id = ch.openPosition(symKey, true, 100_000, 2_400_000, type(uint256).max, block.timestamp + 60);
        vm.stopPrank();

        vm.warp(START_TS + 60);
        refreshPrice(1100e8);

        vm.prank(trader);
        ch.closePosition(id, 0, block.timestamp + 60);

        assertEq(ch.unpaidClaimE6(trader), 2_183_367, "same E6 deferral vector as 6dp");
        assertEq(ch.availableE6(trader), 10_200_000, "same funded credit as 6dp");
        assertEq(usdt0.balanceOf(address(vault)), 0, "drained to exactly zero tokens");
        _custody18Exact();

        // Nothing to collect yet, and the debt survives the attempt.
        vm.prank(trader);
        vm.expectRevert(MidnatClearingHouse.NoVaultCash.selector);
        ch.claimDeferredPayout();

        // A donation of exactly one micro pays one micro of the claim: the
        // 12-decimal scale never rounds a claim up or down.
        usdt0.mint(address(vault), SCALE);
        vm.prank(trader);
        uint256 paid = ch.claimDeferredPayout();
        assertEq(paid, 1, "one micro of cash pays exactly one micro of claim");
        assertEq(ch.unpaidClaimE6(trader), 2_183_366);
        assertEq(usdt0.balanceOf(address(vault)), 0);
        _custody18Exact();
    }
}

/// @notice Fee-on-transfer custody law: the clearing house credits ONLY what
///         actually arrived (balance-diff), so its custody identity survives
///         non-standard tokens. (The vault is documented as requiring a
///         standard token; canonical collateral USD\u20ae0 is standard.)
contract FeeOnTransferTest is Test {
    FeeOnTransferERC20 internal fot;
    MidnatOracleAnchor internal anchor;
    MidnatVault internal vault;
    MidnatInsuranceFund internal insurance;
    MidnatClearingHouse internal ch;
    address internal trader;

    function setUp() public {
        vm.warp(1_800_000_000);
        trader = makeAddr("trader");
        fot = new FeeOnTransferERC20(6, 100); // 1% burn on every transfer
        anchor = new MidnatOracleAnchor(makeAddr("signer"));
        vault = new MidnatVault(IERC20(address(fot)));
        insurance = new MidnatInsuranceFund(IERC20(address(fot)));
        address reviewAuthority = makeAddr("independent-reviewer");
        ch = new MidnatClearingHouse(
            IERC20(address(fot)),
            IMidnatOracleAnchor(address(anchor)),
            IMidnatVaultSettlement(address(vault)),
            IMidnatInsuranceCover(address(insurance)),
            makeAddr("independent-reviewer"),
            makeAddr("keeper"),
            makeAddr("keeper"),
            8000,
            100_000,
            1_000_000,
            address(this)
        );
        MidnatReviewGate reviewGate = MidnatReviewGate(address(ch.reviewGate()));
        bytes32 reviewDigest = keccak256("fee-on-transfer-test-reviewed-release");
        vm.prank(reviewAuthority);
        reviewGate.setReviewApproval(reviewDigest, true);
        ch.enableLaunch(reviewDigest);
        ch.setGlobalMode(ch.MODE_NORMAL());
        vault.wireClearingHouse(address(ch));
        insurance.wireClearingHouse(address(ch));
        insurance.wireVault(address(vault));
    }

    function test_deposit_creditsActualReceived_custodyExact() public {
        fot.mint(trader, 2_000_000);
        vm.startPrank(trader);
        fot.approve(address(ch), type(uint256).max);
        ch.deposit(1_000_000);
        vm.stopPrank();

        // 1% burned in transit: credited 990_000, never 1_000_000.
        assertEq(ch.availableE6(trader), 990_000);
        assertEq(fot.balanceOf(address(ch)), 990_000);
        assertEq(ch.custodyLedgerE6(), 990_000, "ledger == tokens actually held");

        // Withdraw debits the ledger fully; the transit burn is the
        // trader's cost, not the custody's.
        vm.prank(trader);
        ch.withdraw(990_000);
        assertEq(fot.balanceOf(address(ch)), 0);
        assertEq(ch.custodyLedgerE6(), 0);
        assertEq(fot.balanceOf(trader), 1_000_000 + 980_100, "1% lost each way");
    }
}
