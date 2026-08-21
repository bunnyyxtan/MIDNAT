// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {MockERC20} from "../mocks/MockERC20.sol";
import {MidnatOracleAnchor} from "../../src/MidnatOracleAnchor.sol";
import {MidnatVault} from "../../src/MidnatVault.sol";
import {MidnatClearingHouse} from "../../src/MidnatClearingHouse.sol";

/// @notice Bounded random driver for the invariant suite. Every action is a
///         real user action through the real interfaces (including the real
///         signed-oracle path); failures are swallowed because an honest
///         refusal is a valid outcome - the invariants must hold in every
///         reachable state, including the refused ones.
contract ProtocolHandler is Test {
    MockERC20 internal immutable usdt0;
    MidnatOracleAnchor internal immutable anchor;
    MidnatVault internal immutable vault;
    MidnatClearingHouse internal immutable ch;
    uint256 internal immutable signerPk;
    address internal immutable keeper;

    string[] internal symbols;
    bytes32[] internal keys;
    uint256[] internal pricesE8;

    address[] public lps;
    address[] public traders;
    uint256[] public openIds;

    /// @dev Ghost: every token unit ever minted into the system.
    uint256 public mintedTotal;

    uint256 public nLpDeposit;
    uint256 public nLpRedeem;
    uint256 public nTraderDeposit;
    uint256 public nTraderWithdraw;
    uint256 public nOpen;
    uint256 public nClose;
    uint256 public nLiquidate;
    uint256 public nClaim;
    uint256 public nPriceMove;

    bytes32 private constant DOMAIN_TYPEHASH = keccak256("EIP712Domain(string name,string version,uint256 chainId)");
    bytes32 private constant REPORT_TYPEHASH =
        keccak256("PriceReport(string symbol,uint256 price,uint256 confidenceBps,uint256 timestamp)");

    constructor(
        MockERC20 usdt0_,
        MidnatOracleAnchor anchor_,
        MidnatVault vault_,
        MidnatClearingHouse ch_,
        uint256 signerPk_,
        address keeper_,
        string[] memory symbols_,
        uint256[] memory prices_
    ) {
        usdt0 = usdt0_;
        anchor = anchor_;
        vault = vault_;
        ch = ch_;
        signerPk = signerPk_;
        keeper = keeper_;
        for (uint256 i = 0; i < symbols_.length; i++) {
            symbols.push(symbols_[i]);
            keys.push(keccak256(bytes(symbols_[i])));
            pricesE8.push(prices_[i]);
        }
        lps.push(makeAddr("h_lp1"));
        lps.push(makeAddr("h_lp2"));
        traders.push(makeAddr("h_t1"));
        traders.push(makeAddr("h_t2"));
        traders.push(makeAddr("h_t3"));
    }

    // ------------------------------------------------------------------
    // Actor / accounting surface for the invariant contract
    // ------------------------------------------------------------------

    function allActors() external view returns (address[] memory out) {
        out = new address[](lps.length + traders.length);
        uint256 n;
        for (uint256 i = 0; i < lps.length; i++) out[n++] = lps[i];
        for (uint256 i = 0; i < traders.length; i++) out[n++] = traders[i];
    }

    function openIdCount() external view returns (uint256) {
        return openIds.length;
    }

    function symbolKeyAt(uint256 i) external view returns (bytes32) {
        return keys[i];
    }

    function symbolCount() external view returns (uint256) {
        return keys.length;
    }

    /// @dev Called once from setUp (never fuzzed): without standing LP
    ///      capital every open is refused for lack of capacity and the
    ///      invariant campaign degenerates into testing an idle system.
    function seedVault(uint256 amount) external {
        address who = lps[0];
        _mintTo(who, amount);
        vm.startPrank(who);
        usdt0.approve(address(vault), amount);
        vault.deposit(amount, who);
        vm.stopPrank();
    }

    // ------------------------------------------------------------------
    // LP actions
    // ------------------------------------------------------------------

    function lpDeposit(uint256 actorSeed, uint256 amountSeed) external {
        address who = lps[actorSeed % lps.length];
        uint256 amount = bound(amountSeed, 1_000_000, 50_000_000);
        _mintTo(who, amount);
        vm.startPrank(who);
        usdt0.approve(address(vault), amount);
        try vault.deposit(amount, who) {
            nLpDeposit++;
        } catch {}
        vm.stopPrank();
    }

    function lpRedeem(uint256 actorSeed, uint256 sharesSeed) external {
        address who = lps[actorSeed % lps.length];
        uint256 max;
        try vault.maxRedeem(who) returns (uint256 m) {
            max = m;
        } catch {
            return; // stale NAV: share flows are refused by design
        }
        if (max == 0) return;
        uint256 shares = bound(sharesSeed, 1, max);
        vm.prank(who);
        try vault.redeem(shares, who, who) {
            nLpRedeem++;
        } catch {}
    }

    // ------------------------------------------------------------------
    // Trader actions
    // ------------------------------------------------------------------

    function traderDeposit(uint256 actorSeed, uint256 amountSeed) external {
        address who = traders[actorSeed % traders.length];
        uint256 amount = bound(amountSeed, 200_000, 10_000_000);
        _fund(who, amount);
        nTraderDeposit++;
    }

    function traderWithdraw(uint256 actorSeed, uint256 amountSeed) external {
        address who = traders[actorSeed % traders.length];
        uint256 avail = ch.availableE6(who);
        if (avail == 0) return;
        uint256 amount = bound(amountSeed, 1, avail);
        vm.prank(who);
        try ch.withdraw(amount) {
            nTraderWithdraw++;
        } catch {}
    }

    function openPosition(uint256 actorSeed, uint256 symSeed, bool isLong, uint256 collSeed, uint256 levSeed)
        external
    {
        address who = traders[actorSeed % traders.length];
        bytes32 key = keys[symSeed % keys.length];
        uint256 coll = bound(collSeed, 100_000, 1_000_000);
        uint256 lev = bound(levSeed, 2, 12);
        uint256 size = coll * lev;

        // Keep the trader funded so opens actually land: an under-funded
        // actor would only ever exercise the refusal path.
        uint256 need = coll + (size / 100) + 1;
        uint256 avail = ch.availableE6(who);
        if (avail < need) _fund(who, need - avail);

        vm.prank(who);
        try ch.openPosition(key, isLong, coll, size, isLong ? type(uint256).max : 0, block.timestamp + 60) returns (
            uint256 id
        ) {
            openIds.push(id);
            nOpen++;
        } catch {}
    }

    function closePosition(uint256 idSeed) external {
        if (openIds.length == 0) return;
        uint256 idx = idSeed % openIds.length;
        uint256 id = openIds[idx];
        MidnatClearingHouse.Position memory p = ch.getPosition(id);
        vm.prank(p.owner);
        try ch.closePosition(id, p.isLong ? 0 : type(uint256).max, block.timestamp + 60) {
            _removeId(idx);
            nClose++;
        } catch {}
    }

    /// Collecting a deferred payout must never break an invariant either -
    /// through the claimant's own entry point or the permissionless sweep.
    function claimDeferred(uint256 actorSeed, uint256 maxSeed) external {
        if (maxSeed % 2 == 0) {
            address who = traders[actorSeed % traders.length];
            vm.prank(who);
            try ch.claimDeferredPayout() {
                nClaim++;
            } catch {}
        } else {
            try ch.processDeferredClaims(bound(maxSeed, 1, 8)) {
                nClaim++;
            } catch {}
        }
    }

    function liquidate(uint256 idSeed) external {
        if (openIds.length == 0) return;
        uint256 idx = idSeed % openIds.length;
        uint256 id = openIds[idx];
        vm.prank(keeper);
        try ch.liquidate(id) {
            _removeId(idx);
            nLiquidate++;
        } catch {}
    }

    // ------------------------------------------------------------------
    // Oracle / time / funding
    // ------------------------------------------------------------------

    function movePrice(uint256 symSeed, uint256 dtSeed, uint256 bpsSeed, bool up) external {
        uint256 i = symSeed % symbols.length;
        uint256 bps = bound(bpsSeed, 1, 3000);
        uint256 p = pricesE8[i];
        uint256 np = up ? p + (p * bps) / 10_000 : p - (p * bps) / 10_000;
        if (np < 1e8) np = 1e8;
        if (np > 100_000e8) np = 100_000e8;
        pricesE8[i] = np;
        vm.warp(block.timestamp + bound(dtSeed, 1, 90));
        _anchorAll();
        nPriceMove++;
    }

    /// @dev Time passes with no new report: prices go stale and the whole
    ///      system must refuse rather than misprice.
    function warpOnly(uint256 dtSeed) external {
        vm.warp(block.timestamp + bound(dtSeed, 1, 600));
    }

    function refreshOracle(uint256 dtSeed) external {
        vm.warp(block.timestamp + bound(dtSeed, 1, 60));
        _anchorAll();
    }

    function setFundingRate(uint256 symSeed, int256 rateSeed) external {
        bytes32 key = keys[symSeed % keys.length];
        int64 rate = int64(bound(rateSeed, -2000, 2000));
        vm.prank(keeper);
        try ch.setFundingRate(key, rate) {} catch {}
    }

    function pokeFunding(uint256 symSeed) external {
        bytes32 key = keys[symSeed % keys.length];
        try ch.pokeFunding(key) {} catch {}
    }

    // ------------------------------------------------------------------
    // Internals
    // ------------------------------------------------------------------

    function _fund(address who, uint256 amount) internal {
        _mintTo(who, amount);
        vm.startPrank(who);
        usdt0.approve(address(ch), amount);
        try ch.deposit(amount) {} catch {}
        vm.stopPrank();
    }

    function _mintTo(address who, uint256 amount) internal {
        usdt0.mint(who, amount);
        mintedTotal += amount;
    }

    function _removeId(uint256 idx) internal {
        openIds[idx] = openIds[openIds.length - 1];
        openIds.pop();
    }

    function _anchorAll() internal {
        uint256 n = symbols.length;
        MidnatOracleAnchor.Report[] memory reports = new MidnatOracleAnchor.Report[](n);
        bytes[] memory sigs = new bytes[](n);
        for (uint256 i = 0; i < n; i++) {
            reports[i] = MidnatOracleAnchor.Report({
                symbol: symbols[i],
                price: pricesE8[i],
                confidenceBps: 40,
                timestamp: block.timestamp
            });
            sigs[i] = _signReport(reports[i]);
        }
        try anchor.anchorReports(reports, sigs) {} catch {}
    }

    function _signReport(MidnatOracleAnchor.Report memory r) internal view returns (bytes memory) {
        bytes32 ds = keccak256(
            abi.encode(DOMAIN_TYPEHASH, keccak256(bytes("Midnat Oracle")), keccak256(bytes("1")), block.chainid)
        );
        bytes32 structHash =
            keccak256(abi.encode(REPORT_TYPEHASH, keccak256(bytes(r.symbol)), r.price, r.confidenceBps, r.timestamp));
        (uint8 v, bytes32 rr, bytes32 ss) = vm.sign(signerPk, keccak256(abi.encodePacked("\x19\x01", ds, structHash)));
        return abi.encodePacked(rr, ss, v);
    }
}
