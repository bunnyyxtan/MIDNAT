// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {BaseTest} from "./Base.t.sol";
import {MidnatClearingHouse} from "../src/MidnatClearingHouse.sol";
import {MidnatVault} from "../src/MidnatVault.sol";
import {MidnatInsuranceFund} from "../src/MidnatInsuranceFund.sol";
import {MidnatReviewGate} from "../src/MidnatReviewGate.sol";
import {
    IMidnatOracleAnchor,
    IMidnatVaultSettlement,
    IMidnatInsuranceCover
} from "../src/interfaces/IMidnat.sol";

/// @notice A public deployment may exist before it may accept value. The launch
///         lock is an on-chain boundary, not a deployment-script convention:
///         neither the setup owner nor an emergency keeper can bypass it.
contract LaunchLockTest is BaseTest {
    function test_mainnetStyleDeployment_staysValueLockedUntilSeparateAuthorityActivates() public {
        address authority = makeAddr("launch-authority");
        MidnatVault lockedVault = new MidnatVault(IERC20(address(usdt0)));
        MidnatInsuranceFund lockedInsurance = new MidnatInsuranceFund(IERC20(address(usdt0)));
        address reviewer = makeAddr("independent-reviewer");
        MidnatClearingHouse lockedCh = new MidnatClearingHouse(
            IERC20(address(usdt0)),
            IMidnatOracleAnchor(address(anchor)),
            IMidnatVaultSettlement(address(lockedVault)),
            IMidnatInsuranceCover(address(lockedInsurance)),
            reviewer,
            keeper,
            keeper,
            8000,
            100_000,
            1_000_000,
            authority
        );
        MidnatReviewGate lockedReviewGate = MidnatReviewGate(address(lockedCh.reviewGate()));
        lockedVault.wireClearingHouse(address(lockedCh));
        lockedInsurance.wireClearingHouse(address(lockedCh));
        lockedInsurance.wireVault(address(lockedVault));
        lockedCh.listMarket(SYM, defaultParams());

        assertFalse(lockedCh.launchEnabled());
        assertEq(lockedCh.globalMode(), lockedCh.MODE_CLOSE_ONLY());
        assertEq(lockedVault.maxDeposit(lp), 0, "LP deposits exposed before review activation");

        usdt0.mint(lp, 10_000_000);
        vm.startPrank(lp);
        usdt0.approve(address(lockedVault), type(uint256).max);
        vm.expectRevert();
        lockedVault.deposit(10_000_000, lp);
        vm.stopPrank();

        usdt0.mint(trader, 2_000_000);
        vm.startPrank(trader);
        usdt0.approve(address(lockedCh), type(uint256).max);
        vm.expectRevert(MidnatClearingHouse.LaunchLocked.selector);
        lockedCh.deposit(2_000_000);
        vm.stopPrank();

        vm.expectRevert(MidnatClearingHouse.NotAuthorized.selector);
        lockedCh.enableLaunch(keccak256("reviewed-release"));

        vm.prank(authority);
        vm.expectRevert(MidnatClearingHouse.LaunchAuthorityMustOwn.selector);
        lockedCh.enableLaunch(keccak256("reviewed-release"));

        lockedCh.transferOwnership(authority);
        vm.prank(authority);
        lockedCh.acceptOwnership();

        vm.prank(authority);
        vm.expectRevert(MidnatClearingHouse.BadParam.selector);
        lockedCh.enableLaunch(bytes32(0));

        bytes32 digest = keccak256("reviewed-release");
        vm.prank(authority);
        vm.expectRevert(MidnatClearingHouse.ReviewNotApproved.selector);
        lockedCh.enableLaunch(digest);

        vm.prank(authority);
        vm.expectRevert(MidnatReviewGate.NotReviewer.selector);
        lockedReviewGate.setReviewApproval(digest, true);

        vm.prank(reviewer);
        lockedReviewGate.setReviewApproval(digest, true);

        vm.prank(authority);
        lockedCh.enableLaunch(digest);

        assertTrue(lockedCh.launchEnabled());
        assertEq(lockedCh.launchReviewDigest(), digest);
        assertEq(lockedCh.globalMode(), lockedCh.MODE_CLOSE_ONLY(), "activation also enabled market risk");

        vm.startPrank(lp);
        lockedVault.deposit(10_000_000, lp);
        vm.stopPrank();
        vm.startPrank(trader);
        lockedCh.deposit(2_000_000);
        vm.expectRevert(MidnatClearingHouse.OpenNotAllowed.selector);
        lockedCh.openPosition(symKey, true, 1_000_000, 2_000_000, type(uint256).max, block.timestamp + 60);
        vm.stopPrank();

        // A distinct, observable governance action opens market risk.
        uint8 normalMode = lockedCh.MODE_NORMAL();
        vm.prank(authority);
        lockedCh.setGlobalMode(normalMode);
        vm.prank(trader);
        lockedCh.openPosition(symKey, true, 1_000_000, 2_000_000, type(uint256).max, block.timestamp + 60);

        vm.prank(authority);
        vm.expectRevert(MidnatClearingHouse.LaunchAlreadyEnabled.selector);
        lockedCh.enableLaunch(digest);
    }

    /// @notice An emergency halt must survive activation. If governance has
    ///         driven a locked deployment to MODE_HALTED, enableLaunch must
    ///         revert rather than silently overwrite the halt with CLOSE_ONLY.
    ///         Recovery must be a separate, visible setGlobalMode action.
    function test_haltedLockedDeployment_cannotEnableLaunch() public {
        address authority = makeAddr("launch-authority");
        MidnatVault lockedVault = new MidnatVault(IERC20(address(usdt0)));
        MidnatInsuranceFund lockedInsurance = new MidnatInsuranceFund(IERC20(address(usdt0)));
        address reviewer = makeAddr("independent-reviewer");
        MidnatClearingHouse lockedCh = new MidnatClearingHouse(
            IERC20(address(usdt0)),
            IMidnatOracleAnchor(address(anchor)),
            IMidnatVaultSettlement(address(lockedVault)),
            IMidnatInsuranceCover(address(lockedInsurance)),
            reviewer,
            keeper,
            keeper,
            8000,
            100_000,
            1_000_000,
            authority
        );
        MidnatReviewGate lockedReviewGate = MidnatReviewGate(address(lockedCh.reviewGate()));
        lockedVault.wireClearingHouse(address(lockedCh));
        lockedInsurance.wireClearingHouse(address(lockedCh));
        lockedInsurance.wireVault(address(lockedVault));
        lockedCh.listMarket(SYM, defaultParams());

        lockedCh.transferOwnership(authority);
        vm.prank(authority);
        lockedCh.acceptOwnership();

        bytes32 digest = keccak256("reviewed-release");
        vm.prank(reviewer);
        lockedReviewGate.setReviewApproval(digest, true);

        // Emergency halt is declared before launch is enabled.
        uint8 haltedMode = lockedCh.MODE_HALTED();
        vm.prank(authority);
        lockedCh.setGlobalMode(haltedMode);
        assertEq(lockedCh.globalMode(), haltedMode);

        // Activation must fail closed while HALTED, even with a valid approval.
        vm.prank(authority);
        vm.expectRevert(MidnatClearingHouse.Halted.selector);
        lockedCh.enableLaunch(digest);

        // Nothing changed: still locked, no digest recorded, still HALTED.
        assertFalse(lockedCh.launchEnabled(), "launch enabled despite halt");
        assertEq(lockedCh.launchReviewDigest(), bytes32(0), "review digest recorded despite halt");
        assertEq(lockedCh.globalMode(), haltedMode, "halt overwritten by activation");

        // Recovery is a separate, visible governance action; then launch works.
        uint8 closeOnly = lockedCh.MODE_CLOSE_ONLY();
        vm.prank(authority);
        lockedCh.setGlobalMode(closeOnly);
        vm.prank(authority);
        lockedCh.enableLaunch(digest);
        assertTrue(lockedCh.launchEnabled());
        assertEq(lockedCh.launchReviewDigest(), digest);
        assertEq(lockedCh.globalMode(), closeOnly);
    }

    function test_constructorRefusesReviewerControlledByAnyLaunchAuthority() public {
        address authority = makeAddr("launch-authority");
        MidnatVault lockedVault = new MidnatVault(IERC20(address(usdt0)));
        MidnatInsuranceFund lockedInsurance = new MidnatInsuranceFund(IERC20(address(usdt0)));

        vm.expectRevert(MidnatClearingHouse.ReviewAuthorityNotIndependent.selector);
        new MidnatClearingHouse(
            IERC20(address(usdt0)),
            IMidnatOracleAnchor(address(anchor)),
            IMidnatVaultSettlement(address(lockedVault)),
            IMidnatInsuranceCover(address(lockedInsurance)),
            authority,
            keeper,
            keeper,
            8000,
            100_000,
            1_000_000,
            authority
        );
    }
}