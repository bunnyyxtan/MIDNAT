// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {MockERC20} from "../mocks/MockERC20.sol";
import {MidnatOracleAnchor} from "../../src/MidnatOracleAnchor.sol";
import {MidnatVault} from "../../src/MidnatVault.sol";
import {MidnatClearingHouse} from "../../src/MidnatClearingHouse.sol";
import {MidnatInsuranceFund} from "../../src/MidnatInsuranceFund.sol";

/// @notice Bounded random driver that EXERCISES the insurance backstop and the
///         bad-debt paths, tracking every token minted so a conservation and a
///         solvency invariant can be asserted over the whole system including
///         the ring-fenced fund. Honest refusals are swallowed.
contract InsuranceHandler is Test {
    MockERC20 internal immutable usdt0;
    MidnatOracleAnchor internal immutable anchor;
    MidnatVault internal immutable vault;
    MidnatClearingHouse internal immutable ch;
    MidnatInsuranceFund internal immutable insurance;
    uint256 internal immutable signerPk;
    address internal immutable keeper;

    string internal symbol;
    bytes32 internal key;
    uint256 internal basePriceE8;

    address[] public traders;
    address internal lp;
    address internal donor;
    uint256[] public openIds;

    /// @dev Ghost: every token unit ever minted into the whole system.
    uint256 public mintedTotal;

    uint256 public nOpen;
    uint256 public nClose;
    uint256 public nLiquidate;
    uint256 public nFundInsurance;
    uint256 public nApplyInsurance;
    uint256 public nRecap;
    uint256 public nClaim;

    bytes32 private constant DOMAIN_TYPEHASH = keccak256("EIP712Domain(string name,string version,uint256 chainId)");
    bytes32 private constant REPORT_TYPEHASH =
        keccak256("PriceReport(string symbol,uint256 price,uint256 confidenceBps,uint256 timestamp)");

    constructor(
        MockERC20 usdt0_,
        MidnatOracleAnchor anchor_,
        MidnatVault vault_,
        MidnatClearingHouse ch_,
        MidnatInsuranceFund insurance_,
        uint256 signerPk_,
        address keeper_,
        string memory symbol_,
        uint256 basePriceE8_
    ) {
        usdt0 = usdt0_;
        anchor = anchor_;
        vault = vault_;
        ch = ch_;
        insurance = insurance_;
        signerPk = signerPk_;
        keeper = keeper_;
        symbol = symbol_;
        key = keccak256(bytes(symbol_));
        basePriceE8 = basePriceE8_;
        lp = makeAddr("ih_lp");
        donor = makeAddr("ih_donor");
        traders.push(makeAddr("ih_t1"));
        traders.push(makeAddr("ih_t2"));
        traders.push(makeAddr("ih_t3"));
    }

    function allActors() external view returns (address[] memory out) {
        out = new address[](traders.length + 2);
        uint256 n;
        for (uint256 i = 0; i < traders.length; i++) out[n++] = traders[i];
        out[n++] = lp;
        out[n++] = donor;
    }

    function openIdCount() external view returns (uint256) {
        return openIds.length;
    }

    // ------------------------------------------------------------------
    // Seeding (setUp only)
    // ------------------------------------------------------------------

    function seedVault(uint256 amount) external {
        _mintTo(lp, amount);
        vm.startPrank(lp);
        usdt0.approve(address(vault), amount);
        vault.deposit(amount, lp);
        vm.stopPrank();
    }

    // ------------------------------------------------------------------
    // Fuzzed actions
    // ------------------------------------------------------------------

    function fundInsurance(uint256 amountSeed) external {
        uint256 amount = bound(amountSeed, 100_000, 20_000_000);
        _mintTo(donor, amount);
        vm.startPrank(donor);
        usdt0.approve(address(insurance), amount);
        try insurance.fund(amount) {
            nFundInsurance++;
        } catch {}
        vm.stopPrank();
    }

    function open(uint256 actorSeed, bool isLong, uint256 collSeed, uint256 levSeed) external {
        address who = traders[actorSeed % traders.length];
        uint256 coll = bound(collSeed, 200_000, 3_000_000);
        uint256 lev = bound(levSeed, 2, 20);
        uint256 size = coll * lev;
        _fund(who, coll + 100_000);
        vm.prank(who);
        try ch.openPosition(key, isLong, coll, size, isLong ? type(uint256).max : 0, block.timestamp + 60) returns (
            uint256 id
        ) {
            openIds.push(id);
            nOpen++;
        } catch {}
    }

    function close(uint256 idSeed) external {
        if (openIds.length == 0) return;
        uint256 id = openIds[idSeed % openIds.length];
        MidnatClearingHouse.Position memory p = ch.getPosition(id);
        if (p.status != ch.STATUS_OPEN()) return;
        vm.prank(p.owner);
        try ch.closePosition(id, p.isLong ? 0 : type(uint256).max, block.timestamp + 60) {
            nClose++;
        } catch {}
    }

    function liquidate(uint256 idSeed) external {
        if (openIds.length == 0) return;
        uint256 id = openIds[idSeed % openIds.length];
        vm.prank(keeper);
        try ch.liquidate(id) {
            nLiquidate++;
        } catch {}
    }

    function movePrice(uint256 priceSeed) external {
        // +/- 40% band around base: enough to drive both winners and wipeouts.
        uint256 price = bound(priceSeed, (basePriceE8 * 60) / 100, (basePriceE8 * 140) / 100);
        vm.warp(block.timestamp + 30);
        _anchor(price);
    }

    function warp(uint256 secsSeed) external {
        uint256 s = bound(secsSeed, 1, 3600);
        vm.warp(block.timestamp + s);
        _anchor(basePriceE8);
    }

    function applyInsurance(uint256 maxSeed) external {
        uint256 maxE6 = bound(maxSeed, 0, 20_000_000);
        try insurance.applyInsuranceToBadDebt(maxE6) {
            nApplyInsurance++;
        } catch {}
    }

    function recapitalize(uint256 amountSeed) external {
        uint256 debt = insurance.totalBadDebtE6();
        if (debt == 0) return;
        uint256 amount = bound(amountSeed, 1, debt);
        _mintTo(donor, amount);
        vm.startPrank(donor);
        usdt0.approve(address(insurance), amount);
        try insurance.recapitalizeBadDebt(amount) {
            nRecap++;
        } catch {}
        vm.stopPrank();
    }

    function claim(uint256 maxSeed) external {
        uint256 m = bound(maxSeed, 0, 32);
        try ch.processDeferredClaims(m) {
            nClaim++;
        } catch {}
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

    function _anchor(uint256 priceE8) internal {
        MidnatOracleAnchor.Report[] memory reports = new MidnatOracleAnchor.Report[](1);
        reports[0] =
            MidnatOracleAnchor.Report({symbol: symbol, price: priceE8, confidenceBps: 40, timestamp: block.timestamp});
        bytes[] memory sigs = new bytes[](1);
        bytes32 ds = keccak256(
            abi.encode(DOMAIN_TYPEHASH, keccak256(bytes("Midnat Oracle")), keccak256(bytes("1")), block.chainid)
        );
        bytes32 structHash = keccak256(
            abi.encode(REPORT_TYPEHASH, keccak256(bytes(symbol)), priceE8, uint256(40), block.timestamp)
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", ds, structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(signerPk, digest);
        sigs[0] = abi.encodePacked(r, s, v);
        try anchor.anchorReports(reports, sigs) {} catch {}
    }
}
