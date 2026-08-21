// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {MockERC20} from "../mocks/MockERC20.sol";
import {MidnatOracleAnchor} from "../../src/MidnatOracleAnchor.sol";
import {MidnatClearingHouse} from "../../src/MidnatClearingHouse.sol";

/// @notice Bounded random driver for the resting-order invariant suite.
///         Every action is a real user or keeper action through the real
///         interfaces. Failures are swallowed: an honest refusal is a valid
///         outcome, and the invariants must hold in refused states too.
contract LimitOrderHandler is Test {
    MockERC20 internal immutable usdt0;
    MidnatOracleAnchor internal immutable anchor;
    MidnatClearingHouse internal immutable ch;
    uint256 internal immutable signerPk;
    bytes32 internal immutable symKey;
    string internal symbol;

    address[] public traders;
    uint256[] public orderIds;

    /// @dev Ghost: the terminal status each order has been observed in. An
    ///      order that reaches two different terminals, or the same terminal
    ///      twice by way of a second release, breaks the lifecycle law.
    mapping(uint256 => uint8) public terminalSeen;
    /// @dev Ghost: how many times an order has left the resting state.
    mapping(uint256 => uint256) public terminalCount;
    uint256 public terminalViolations;
    /// @dev Ghost: a terminal action that released an amount other than the
    ///      order's own reservation. Comparing statuses alone cannot see a
    ///      second release into the same terminal state; comparing the money
    ///      can.
    uint256 public releaseMismatches;

    uint256 public nPlace;
    uint256 public nCancel;
    uint256 public nExecute;
    uint256 public nExpire;
    uint256 public nPriceMove;

    bytes32 private constant DOMAIN_TYPEHASH = keccak256("EIP712Domain(string name,string version,uint256 chainId)");
    bytes32 private constant REPORT_TYPEHASH =
        keccak256("PriceReport(string symbol,uint256 price,uint256 confidenceBps,uint256 timestamp)");

    constructor(
        MockERC20 usdt0_,
        MidnatOracleAnchor anchor_,
        MidnatClearingHouse ch_,
        uint256 signerPk_,
        string memory symbol_,
        address[] memory traders_
    ) {
        usdt0 = usdt0_;
        anchor = anchor_;
        ch = ch_;
        signerPk = signerPk_;
        symbol = symbol_;
        symKey = keccak256(bytes(symbol_));
        for (uint256 i = 0; i < traders_.length; i++) {
            traders.push(traders_[i]);
        }
    }

    function tradersLength() external view returns (uint256) {
        return traders.length;
    }

    function orderIdsLength() external view returns (uint256) {
        return orderIds.length;
    }

    function _trader(uint256 seed) internal view returns (address) {
        return traders[seed % traders.length];
    }

    /// @dev Record the transition out of RESTING and flag any second one.
    function _observe(uint256 orderId) internal {
        uint8 status = ch.getLimitOrder(orderId).status;
        if (status == ch.ORDER_RESTING() || status == 0) return;
        if (terminalCount[orderId] == 0) {
            terminalSeen[orderId] = status;
            terminalCount[orderId] = 1;
        } else if (terminalSeen[orderId] != status) {
            terminalViolations++;
        }
    }

    /// @dev Whatever a terminal action does, the owner's reservation must
    ///      fall by exactly the order's own reservation: never twice, never
    ///      partially, never someone else's.
    function _checkRelease(uint256 orderId, address owner, uint256 reservedBefore, uint256 orderReserve, bool moved)
        internal
    {
        uint256 reservedAfter = ch.reservedE6(owner);
        if (!moved) {
            if (reservedAfter != reservedBefore) releaseMismatches++;
            return;
        }
        if (reservedBefore - reservedAfter != orderReserve) releaseMismatches++;
        if (terminalCount[orderId] > 1) releaseMismatches++;
    }

    function place(uint256 who, bool isLong, uint256 collSeed, uint256 sizeSeed, uint256 limitSeed, uint256 expirySeed)
        external
    {
        address t = _trader(who);
        uint256 coll = bound(collSeed, 1e6, 200e6);
        uint256 size = bound(sizeSeed, coll, coll * 25);
        // Limits sit inside the price band the driver actually walks, and
        // expiries inside the horizon it actually warps through. Wider
        // bounds look thorough and quietly make the fill and expiry paths
        // unreachable, which is how an invariant suite goes vacuous.
        uint256 limitE8 = bound(limitSeed, 100e8, 340e8);
        uint64 expiry = expirySeed % 3 == 0 ? 0 : uint64(block.timestamp + bound(expirySeed, 1, 1_200));
        vm.prank(t);
        try ch.placeLimitOrder(symKey, isLong, coll, size, limitE8, expiry) returns (uint256 id) {
            orderIds.push(id);
            nPlace++;
        } catch {}
    }

    function cancel(uint256 idSeed) external {
        if (orderIds.length == 0) return;
        uint256 orderId = orderIds[idSeed % orderIds.length];
        (address owner, uint256 reserve, uint256 before) = _preTerminal(orderId);
        bool moved;
        vm.prank(owner);
        try ch.cancelLimitOrder(orderId) {
            nCancel++;
            moved = true;
        } catch {}
        _observe(orderId);
        _checkRelease(orderId, owner, before, reserve, moved);
    }

    /// @dev Cancellation attempted by someone who does not own the order.
    function cancelForeign(uint256 idSeed, uint256 who) external {
        if (orderIds.length == 0) return;
        uint256 orderId = orderIds[idSeed % orderIds.length];
        (address owner, uint256 reserve, uint256 before) = _preTerminal(orderId);
        bool moved;
        vm.prank(_trader(who));
        try ch.cancelLimitOrder(orderId) {
            nCancel++;
            moved = true;
        } catch {}
        _observe(orderId);
        _checkRelease(orderId, owner, before, reserve, moved);
    }

    function execute(uint256 idSeed, uint256 who) external {
        if (orderIds.length == 0) return;
        uint256 orderId = orderIds[idSeed % orderIds.length];
        (address owner, uint256 reserve, uint256 before) = _preTerminal(orderId);
        bool moved;
        vm.prank(_trader(who));
        try ch.executeLimitOrder(orderId) {
            nExecute++;
            moved = true;
        } catch {}
        _observe(orderId);
        _checkRelease(orderId, owner, before, reserve, moved);
    }

    function expire(uint256 idSeed, uint256 who) external {
        if (orderIds.length == 0) return;
        uint256 orderId = orderIds[idSeed % orderIds.length];
        (address owner, uint256 reserve, uint256 before) = _preTerminal(orderId);
        bool moved;
        vm.prank(_trader(who));
        try ch.expireLimitOrder(orderId) {
            nExpire++;
            moved = true;
        } catch {}
        _observe(orderId);
        _checkRelease(orderId, owner, before, reserve, moved);
    }

    function _preTerminal(uint256 orderId)
        internal
        view
        returns (address owner, uint256 reserve, uint256 reservedBefore)
    {
        MidnatClearingHouse.LimitOrder memory o = ch.getLimitOrder(orderId);
        owner = o.owner;
        reserve = o.reservedE6;
        reservedBefore = ch.reservedE6(owner);
    }

    function withdrawSome(uint256 who, uint256 amtSeed) external {
        address t = _trader(who);
        uint256 amt = bound(amtSeed, 1, 500e6);
        vm.prank(t);
        try ch.withdraw(amt) {} catch {}
    }

    function movePrice(uint256 priceSeed, uint256 warpSeed) external {
        vm.warp(block.timestamp + bound(warpSeed, 1, 600));
        uint256 priceE8 = bound(priceSeed, 60e8, 380e8);
        MidnatOracleAnchor.Report[] memory reports = new MidnatOracleAnchor.Report[](1);
        reports[0] =
            MidnatOracleAnchor.Report({symbol: symbol, price: priceE8, confidenceBps: 40, timestamp: block.timestamp});
        bytes[] memory sigs = new bytes[](1);
        bytes32 ds = keccak256(
            abi.encode(DOMAIN_TYPEHASH, keccak256(bytes("Midnat Oracle")), keccak256(bytes("1")), block.chainid)
        );
        bytes32 structHash = keccak256(
            abi.encode(
                REPORT_TYPEHASH, keccak256(bytes(symbol)), priceE8, uint256(40), uint256(reports[0].timestamp)
            )
        );
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(signerPk, keccak256(abi.encodePacked("\x19\x01", ds, structHash)));
        sigs[0] = abi.encodePacked(r, s, v);
        anchor.anchorReports(reports, sigs);
        nPriceMove++;
    }
}
