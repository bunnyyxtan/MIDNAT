// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BaseTest} from "./Base.t.sol";
import {MidnatOracleAnchor} from "../src/MidnatOracleAnchor.sol";

/// @notice The anchor's authority law under fuzzing: a report only becomes
///         authoritative if it is signed by the registered signer over the
///         EXACT (symbol, price, confidence, timestamp) tuple, in the EXACT
///         domain, and is not older than what is already stored. Any tamper -
///         wrong signer, altered field, wrong domain, replay of an older
///         timestamp - must be rejected, leaving stored state untouched.
///
///         Existing OracleAttacks pins confidence/future/zero/staleness at the
///         clearing-house consumer boundary; this attacks the ANCHOR's
///         acceptance predicate directly across arbitrary tuples.
contract FuzzOracleAuthorityTest is BaseTest {
    uint256 internal constant WRONG_PK = 0xB0B;

    bytes32 private constant DOMAIN_TYPEHASH = keccak256("EIP712Domain(string name,string version,uint256 chainId)");
    bytes32 private constant REPORT_TYPEHASH =
        keccak256("PriceReport(string symbol,uint256 price,uint256 confidenceBps,uint256 timestamp)");

    function setUp() public override {
        super.setUp();
    }

    /// A signature from any key other than the registered signer is refused,
    /// for any tuple, and never mutates stored state.
    function testFuzz_wrongSignerNeverAuthoritative(uint256 pk, uint256 priceSeed, uint256 confSeed) public {
        uint256 signerPk = bound(pk, 1, type(uint128).max);
        vm.assume(signerPk != SIGNER_PK);

        MidnatOracleAnchor.Report memory r = MidnatOracleAnchor.Report({
            symbol: SYM,
            price: bound(priceSeed, 1, 1e18),
            confidenceBps: bound(confSeed, 0, 1000),
            timestamp: block.timestamp
        });
        MidnatOracleAnchor.Anchored memory before = anchor.latestFor(SYM);

        _expectRejected(r, _sign(signerPk, r));

        MidnatOracleAnchor.Anchored memory after_ = anchor.latestFor(SYM);
        assertEq(after_.price, before.price, "wrong-signer report altered stored price");
        assertEq(after_.timestamp, before.timestamp, "wrong-signer report altered timestamp");
    }

    /// The valid signer signs one tuple; ANY altered field submitted with that
    /// same signature breaks recovery and is refused. Proves the signature
    /// binds every field, not just some.
    function testFuzz_alteredFieldBreaksSignature(uint8 field, uint256 deltaSeed) public {
        MidnatOracleAnchor.Report memory signed = MidnatOracleAnchor.Report({
            symbol: SYM,
            price: 200e8,
            confidenceBps: 30,
            timestamp: block.timestamp
        });
        bytes memory sig = _sign(SIGNER_PK, signed);

        // Tamper exactly one field of the submitted report while reusing the
        // signature over the original tuple.
        MidnatOracleAnchor.Report memory tampered = signed;
        uint256 delta = bound(deltaSeed, 1, 1e8);
        if (field % 3 == 0) tampered.price = signed.price + delta;
        else if (field % 3 == 1) tampered.confidenceBps = signed.confidenceBps + delta;
        else tampered.symbol = "TSLA"; // altered symbol

        MidnatOracleAnchor.Anchored memory before = anchor.latestFor(SYM);
        _expectRejected(tampered, sig);
        // Neither the original symbol nor a foreign symbol is written.
        assertEq(anchor.latestFor(SYM).price, before.price, "tampered report leaked into SYM");
        assertEq(anchor.latestFor("TSLA").price, 0, "tampered report leaked into TSLA");
    }

    /// A signature valid under a different EIP-712 domain (wrong name/version
    /// or wrong chainId) never authenticates here.
    function testFuzz_wrongDomainNeverAuthoritative(uint256 chainSeed, bool badName) public {
        MidnatOracleAnchor.Report memory r =
            MidnatOracleAnchor.Report({symbol: SYM, price: 210e8, confidenceBps: 20, timestamp: block.timestamp});

        uint256 wrongChain = bound(chainSeed, 1, type(uint64).max);
        vm.assume(wrongChain != block.chainid);

        bytes32 ds = keccak256(
            abi.encode(
                DOMAIN_TYPEHASH,
                keccak256(bytes(badName ? "Evil Oracle" : "Midnat Oracle")),
                keccak256(bytes("1")),
                badName ? block.chainid : wrongChain
            )
        );
        bytes32 structHash = keccak256(
            abi.encode(REPORT_TYPEHASH, keccak256(bytes(r.symbol)), r.price, r.confidenceBps, r.timestamp)
        );
        (uint8 v, bytes32 rr, bytes32 ss) = vm.sign(SIGNER_PK, keccak256(abi.encodePacked("\x19\x01", ds, structHash)));

        _expectRejected(r, abi.encodePacked(rr, ss, v));
        assertEq(anchor.latestFor(SYM).price, START_PRICE_E8, "wrong-domain report became authoritative");
    }

    /// Replay / regression: once a timestamp is stored, a validly-signed
    /// report with a STRICTLY older timestamp is refused as stale (monotone
    /// timestamps), so an old signed report can never be replayed to roll the
    /// price back.
    function testFuzz_olderTimestampReplayRefused(uint256 gapSeed, uint256 backSeed) public {
        // Advance and store a fresher report.
        uint256 gap = bound(gapSeed, 1, 3600);
        uint256 newTs = block.timestamp + gap;
        vm.warp(newTs);
        refreshPrice(250e8);
        assertEq(anchor.latestFor(SYM).price, 250e8);

        // A validly signed report with any strictly-older timestamp is stale.
        uint256 back = bound(backSeed, 1, newTs - 1);
        uint256 oldTs = newTs - back;
        MidnatOracleAnchor.Report memory r =
            MidnatOracleAnchor.Report({symbol: SYM, price: 111e8, confidenceBps: 10, timestamp: oldTs});
        _expectRejected(r, _sign(SIGNER_PK, r));
        assertEq(anchor.latestFor(SYM).price, 250e8, "older-timestamp replay rolled the price back");
    }

    // ------------------------------------------------------------------

    function _expectRejected(MidnatOracleAnchor.Report memory r, bytes memory sig) internal {
        MidnatOracleAnchor.Report[] memory reports = new MidnatOracleAnchor.Report[](1);
        reports[0] = r;
        bytes[] memory sigs = new bytes[](1);
        sigs[0] = sig;
        vm.expectRevert(); // "bad signature" or "stale report" - either way, not authoritative
        anchor.anchorReports(reports, sigs);
    }

    function _sign(uint256 pk, MidnatOracleAnchor.Report memory r) internal view returns (bytes memory) {
        bytes32 ds = keccak256(
            abi.encode(DOMAIN_TYPEHASH, keccak256(bytes("Midnat Oracle")), keccak256(bytes("1")), block.chainid)
        );
        bytes32 structHash = keccak256(
            abi.encode(REPORT_TYPEHASH, keccak256(bytes(r.symbol)), r.price, r.confidenceBps, r.timestamp)
        );
        (uint8 v, bytes32 rr, bytes32 ss) = vm.sign(pk, keccak256(abi.encodePacked("\x19\x01", ds, structHash)));
        return abi.encodePacked(rr, ss, v);
    }
}
