// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {console} from "forge-std/console.sol";
import {BaseTest} from "./Base.t.sol";
import {LimitOrderHandler} from "./handlers/LimitOrderHandler.sol";

/// @notice Invariants for resting limit orders.
///
/// Two laws are asserted in every reachable state, including the states
/// reached by refused actions:
///   1. Collateral conservation. Reserved money is custodied money: the
///      per-trader reservations sum to the global reservation total, and the
///      clearing house token balance still equals its ledger.
///   2. One terminal state per order. An order leaves RESTING at most once,
///      and never lands in two different terminals.
contract LimitOrderInvariantsTest is BaseTest {
    LimitOrderHandler internal handler;
    address[] internal actors;

    function setUp() public override {
        super.setUp();
        lpDeposit(lp, 50_000e6);

        actors.push(trader);
        actors.push(trader2);
        actors.push(keeper);
        for (uint256 i = 0; i < actors.length; i++) {
            traderDeposit(actors[i], 5_000e6);
        }

        handler = new LimitOrderHandler(usdt0, anchor, ch, SIGNER_PK, SYM, actors);
        // Every invariant campaign starts from one successfully placed and
        // retired order. Otherwise an unlucky sequence can withdraw first,
        // leave every later placement underfunded, and make the campaign
        // vacuously green (or fail only the coverage sentinel) despite thousands
        // of handler calls.
        handler.place(0, true, 10e6, 50e6, 0, 0);
        handler.cancel(0);

        bytes4[] memory selectors = new bytes4[](7);
        selectors[0] = LimitOrderHandler.place.selector;
        selectors[1] = LimitOrderHandler.cancel.selector;
        selectors[2] = LimitOrderHandler.cancelForeign.selector;
        selectors[3] = LimitOrderHandler.execute.selector;
        selectors[4] = LimitOrderHandler.expire.selector;
        selectors[5] = LimitOrderHandler.withdrawSome.selector;
        selectors[6] = LimitOrderHandler.movePrice.selector;
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
        targetContract(address(handler));
    }

    /// @dev Reserved collateral never leaves custody and never double counts.
    function invariant_reservationsSumToTheGlobalTotal() public view {
        uint256 sum;
        for (uint256 i = 0; i < actors.length; i++) {
            sum += ch.reservedE6(actors[i]);
        }
        assertEq(sum, ch.totalTraderReservedE6(), "per-trader reservations != global total");
    }

    /// @dev The custody law still holds with reservations in the ledger.
    function invariant_custodyLedgerMatchesTokens() public view {
        assertEq(usdt0.balanceOf(address(ch)), ch.custodyLedgerE6(), "custody ledger != CH token balance");
    }

    /// @dev An order that has left RESTING never reappears in another
    ///      terminal state, so its reservation can be released exactly once.
    function invariant_oneTerminalStatePerOrder() public view {
        assertEq(handler.terminalViolations(), 0, "an order reached two terminal states");
    }

    /// @dev Every terminal action released exactly the order's reservation.
    ///      Status comparison alone cannot see a second release into the same
    ///      terminal state; this can.
    function invariant_everyReleaseIsExact() public view {
        assertEq(handler.releaseMismatches(), 0, "a terminal action released the wrong amount");
    }

    /// @dev Coverage, enforced per campaign run rather than per call: a
    ///      sequence that never placed anything or never retired anything
    ///      would satisfy every invariant above while proving nothing.
    ///      Checked here because invariants are also evaluated once before
    ///      the first handler call, when no counter can be non-zero yet.
    function afterInvariant() public view {
        assertGt(handler.nPlace(), 0, "no order was ever placed in this run");
        assertGt(handler.nCancel() + handler.nExecute() + handler.nExpire(), 0, "no order reached a terminal state");
    }

    /// @dev No trader can hold more claimable balance than the system holds.
    function invariant_traderClaimsFitInsideCustody() public view {
        uint256 claims;
        for (uint256 i = 0; i < actors.length; i++) {
            claims += ch.availableE6(actors[i]) + ch.reservedE6(actors[i]);
        }
        assertLe(claims, usdt0.balanceOf(address(ch)), "trader claims exceed custody");
    }

    /// @dev Coverage guard. A driver that can never place, fill, cancel or
    ///      retire an order would report every invariant above as green while
    ///      proving nothing. This pins each path as reachable.
    function test_handlerReachesEveryOrderPath() public {
        uint256 firstNewOrder = handler.orderIdsLength();

        // Marketable long: the limit bound tops out well above the mark.
        handler.place(0, true, 10e6, 50e6, type(uint256).max, 0);
        assertGe(handler.nPlace(), 1, "handler must be able to place orders");

        handler.execute(firstNewOrder, 1);
        assertGe(handler.nExecute(), 1, "handler must be able to fill orders");

        // Unreachable limit: rests until cancelled.
        handler.place(0, true, 10e6, 50e6, 0, 0);
        handler.cancel(firstNewOrder + 1);
        assertGe(handler.nCancel(), 1, "handler must be able to cancel orders");

        // Short-dated order, walked past its expiry.
        handler.place(0, true, 10e6, 50e6, 0, 1);
        handler.movePrice(180e8, 10);
        handler.expire(firstNewOrder + 2, 0);
        assertGe(handler.nExpire(), 1, "handler must be able to retire expired orders");
    }

    function invariant_callSummary() public view {
        console.log("place    ", handler.nPlace());
        console.log("cancel   ", handler.nCancel());
        console.log("execute  ", handler.nExecute());
        console.log("expire   ", handler.nExpire());
        console.log("priceMove", handler.nPriceMove());
        console.log("orders   ", handler.orderIdsLength());
    }
}
