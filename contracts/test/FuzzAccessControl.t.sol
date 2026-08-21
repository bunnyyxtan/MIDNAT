// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BaseTest} from "./Base.t.sol";
import {MidnatClearingHouse} from "../src/MidnatClearingHouse.sol";
import {MidnatVault} from "../src/MidnatVault.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/// @notice Access law under fuzzing: no unprivileged address can perform any
///         privileged action, and the Ownable2Step lifecycle (transfer /
///         accept / renounce) cannot be short-circuited. The owner in these
///         tests is address(this) (the deployer in BaseTest.setUp).
contract FuzzAccessControlTest is BaseTest {
    function setUp() public override {
        super.setUp();
    }

    /// An arbitrary non-owner, non-keeper caller cannot touch any gated
    /// function on the clearing house. Gate reasons differ (NotAuthorized for
    /// keeper-shared, OwnableUnauthorizedAccount for owner-only) but every one
    /// must revert.
    function testFuzz_clearingHouseGates_rejectStranger(address stranger, uint256 modeSeed) public {
        vm.assume(stranger != address(this)); // not owner
        vm.assume(stranger != keeper); // not risk/funding keeper
        vm.assume(stranger != address(0));

        uint8 mode = uint8(bound(modeSeed, 1, 2));

        // Owner-only.
        vm.startPrank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        ch.listMarket("AAPL", defaultParams());

        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        ch.setMarketParams(symKey, defaultParams());

        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        ch.setGlobalRiskParams(8000, 100_000, 1_000_000);

        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        ch.setRiskKeeper(stranger);

        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        ch.setFundingKeeper(stranger);

        // Keeper-or-owner shared: stranger is neither.
        vm.expectRevert(MidnatClearingHouse.NotAuthorized.selector);
        ch.setGlobalMode(mode);

        vm.expectRevert(MidnatClearingHouse.NotAuthorized.selector);
        ch.setMarketMode(symKey, mode);

        vm.expectRevert(MidnatClearingHouse.NotAuthorized.selector);
        ch.setFundingRate(symKey, 100);
        vm.stopPrank();
    }

    /// The vault's settlement channel is clearing-house-only: no stranger, and
    /// not even the owner, may drain it.
    function testFuzz_settlementChannel_clearingHouseOnly(address caller, uint256 amtSeed) public {
        vm.assume(caller != address(ch));
        uint256 amt = bound(amtSeed, 0, 1e18);
        vm.prank(caller);
        vm.expectRevert(MidnatVault.NotClearingHouse.selector);
        vault.settleToClearingHouse(amt);
    }

    /// wireClearingHouse is one-shot AND owner-only: a stranger cannot wire,
    /// and the owner cannot re-wire after it is set.
    function testFuzz_wireClearingHouse_ownerOnce(address stranger, address newCh) public {
        vm.assume(stranger != address(this));
        vm.assume(newCh != address(0));

        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        vault.wireClearingHouse(newCh);

        // Owner is refused too: already wired in setUp.
        vm.expectRevert(MidnatVault.AlreadyWired.selector);
        vault.wireClearingHouse(newCh);
    }

    /// Ownable2Step: a pending nominee is not the owner until acceptance, and
    /// nobody but the nominee can accept. A stranger cannot accept a transfer.
    function testFuzz_twoStepOwnership_pendingIsNotOwner(address nominee, address stranger) public {
        vm.assume(nominee != address(0) && nominee != address(this));
        vm.assume(stranger != nominee && stranger != address(this) && stranger != address(0));

        ch.transferOwnership(nominee); // owner nominates
        assertEq(ch.owner(), address(this), "ownership moved before acceptance");
        assertEq(ch.pendingOwner(), nominee);

        // The nominee cannot yet act as owner.
        vm.prank(nominee);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, nominee));
        ch.setRiskKeeper(nominee);

        // A stranger cannot accept the pending transfer.
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        ch.acceptOwnership();

        // The real nominee accepts and only then holds owner power.
        vm.prank(nominee);
        ch.acceptOwnership();
        assertEq(ch.owner(), nominee, "acceptance did not transfer ownership");
        vm.prank(nominee);
        ch.setRiskKeeper(nominee); // succeeds now
    }

    /// After renounce, ALL owner-only actions are permanently dead - including
    /// for the former owner. Keeper-shared actions still work through the
    /// keeper (renounce does not touch the keeper role), proving the two
    /// authorities are independent.
    function testFuzz_renounce_killsOwnerPowerForever(uint256 modeSeed) public {
        uint8 mode = uint8(bound(modeSeed, 1, 2));
        ch.renounceOwnership();
        assertEq(ch.owner(), address(0), "renounce left an owner");

        // Former owner can no longer perform owner-only actions.
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, address(this)));
        ch.setRiskKeeper(keeper);

        // Keeper role is untouched: keeper-shared actions still function.
        vm.prank(keeper);
        ch.setGlobalMode(mode);
        assertEq(ch.globalMode(), mode, "keeper lost restrict-only authority after renounce");
    }
}
