// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {MidnatOracleAnchorV2} from "../src/MidnatOracleAnchorV2.sol";

contract OracleAnchorV2Test is Test {
    uint256[3] internal pks = [uint256(0xA11CE), uint256(0xB0B), uint256(0xCA11)];
    MidnatOracleAnchorV2 internal anchor;
    address[] internal signers;
    uint256 internal constant START_TS = 1_800_000_000;

    function setUp() public {
        vm.warp(START_TS);
        signers = new address[](3);
        signers[0] = vm.addr(pks[0]);
        signers[1] = vm.addr(pks[1]);
        signers[2] = vm.addr(pks[2]);
        _sortSignerPairs();
        anchor = new MidnatOracleAnchorV2(signers, 2);
    }

    function test_quorumAnchorsAndLegacyReadInterfaceMatches() public {
        MidnatOracleAnchorV2.Report memory report = _report(1, uint64(START_TS), uint64(START_TS + 60));
        _anchor(report, 0, 1);

        MidnatOracleAnchorV2.Anchored memory got = anchor.latestFor("NVDA");
        assertEq(got.price, 180e8);
        assertEq(got.confidenceBps, 40);
        assertEq(got.timestamp, START_TS);
        assertEq(got.anchoredAt, START_TS);

        (uint64 sequence, bytes32 reportHash) = anchor.latestMeta(keccak256(bytes("NVDA")));
        assertEq(sequence, 1);
        assertEq(reportHash, anchor.digestOf(report));
    }

    function test_oneSignerDuplicateAndUnauthorizedSignerAllFail() public {
        MidnatOracleAnchorV2.Report memory report = _report(1, uint64(START_TS), uint64(START_TS + 60));
        MidnatOracleAnchorV2.Report[] memory reports = _singleReport(report);
        bytes[][] memory sigs = new bytes[][](1);

        sigs[0] = new bytes[](1);
        sigs[0][0] = _sign(report, pks[0]);
        vm.expectRevert(MidnatOracleAnchorV2.NotEnoughSignatures.selector);
        anchor.anchorReports(reports, sigs);

        sigs[0] = new bytes[](2);
        sigs[0][0] = _sign(report, pks[0]);
        sigs[0][1] = _sign(report, pks[0]);
        vm.expectRevert(MidnatOracleAnchorV2.SignaturesNotSorted.selector);
        anchor.anchorReports(reports, sigs);

        sigs[0][0] = _sign(report, 0xDEAD);
        sigs[0][1] = _sign(report, pks[2]);
        vm.expectRevert(MidnatOracleAnchorV2.UnauthorizedSigner.selector);
        anchor.anchorReports(reports, sigs);
    }

    function test_sequenceTimestampAndReplayAreStrict() public {
        MidnatOracleAnchorV2.Report memory first = _report(1, uint64(START_TS), uint64(START_TS + 60));
        _anchor(first, 0, 1);

        MidnatOracleAnchorV2.Report memory sameSequence =
            _report(1, uint64(START_TS + 1), uint64(START_TS + 61));
        _expectAnchorRevert(sameSequence, MidnatOracleAnchorV2.BadSequence.selector);

        MidnatOracleAnchorV2.Report memory sameTimestamp = _report(2, uint64(START_TS), uint64(START_TS + 60));
        _expectAnchorRevert(sameTimestamp, MidnatOracleAnchorV2.StaleObservation.selector);

        MidnatOracleAnchorV2.Report memory skipped = _report(3, uint64(START_TS + 1), uint64(START_TS + 61));
        _expectAnchorRevert(skipped, MidnatOracleAnchorV2.BadSequence.selector);

        MidnatOracleAnchorV2.Report memory next = _report(2, uint64(START_TS + 1), uint64(START_TS + 61));
        _anchor(next, 1, 2);
        assertEq(anchor.latestFor("NVDA").price, 180e8);
    }

    function test_signaturesCannotReplayAcrossAnchorContracts() public {
        MidnatOracleAnchorV2 other = new MidnatOracleAnchorV2(signers, 2);
        MidnatOracleAnchorV2.Report memory report = _report(1, uint64(START_TS), uint64(START_TS + 60));

        MidnatOracleAnchorV2.Report[] memory reports = _singleReport(report);
        bytes[][] memory sigs = new bytes[][](1);
        sigs[0] = _sortedSignatures(report, 0, 1);

        vm.expectRevert();
        other.anchorReports(reports, sigs);
    }

    function test_reportWindowRejectsExpiryFutureAndExcessValidity() public {
        MidnatOracleAnchorV2.Report memory expired = _report(1, uint64(START_TS - 10), uint64(START_TS - 1));
        _expectAnchorRevert(expired, MidnatOracleAnchorV2.ReportExpired.selector);

        MidnatOracleAnchorV2.Report memory future = _report(1, uint64(START_TS + 61), uint64(START_TS + 120));
        _expectAnchorRevert(future, MidnatOracleAnchorV2.ReportTooFarAhead.selector);

        MidnatOracleAnchorV2.Report memory tooLong =
            _report(1, uint64(START_TS), uint64(START_TS + anchor.MAX_REPORT_VALIDITY() + 1));
        _expectAnchorRevert(tooLong, MidnatOracleAnchorV2.ValidityWindowTooLong.selector);
    }

    function _report(uint64 sequence, uint64 observedAt, uint64 validUntil)
        internal
        view
        returns (MidnatOracleAnchorV2.Report memory)
    {
        return MidnatOracleAnchorV2.Report({
            symbol: "NVDA",
            price: 180e8,
            confidenceBps: 40,
            observedAt: observedAt,
            validUntil: validUntil,
            sequence: sequence,
            signerSetHash: anchor.signerSetHash()
        });
    }

    function _anchor(MidnatOracleAnchorV2.Report memory report, uint256 a, uint256 b) internal {
        MidnatOracleAnchorV2.Report[] memory reports = _singleReport(report);
        bytes[][] memory sigs = new bytes[][](1);
        sigs[0] = _sortedSignatures(report, a, b);
        anchor.anchorReports(reports, sigs);
    }

    function _expectAnchorRevert(MidnatOracleAnchorV2.Report memory report, bytes4 selector) internal {
        MidnatOracleAnchorV2.Report[] memory reports = _singleReport(report);
        bytes[][] memory sigs = new bytes[][](1);
        sigs[0] = _sortedSignatures(report, 0, 1);
        vm.expectRevert(selector);
        anchor.anchorReports(reports, sigs);
    }

    function _singleReport(MidnatOracleAnchorV2.Report memory report)
        internal
        pure
        returns (MidnatOracleAnchorV2.Report[] memory reports)
    {
        reports = new MidnatOracleAnchorV2.Report[](1);
        reports[0] = report;
    }

    function _sortedSignatures(MidnatOracleAnchorV2.Report memory report, uint256 a, uint256 b)
        internal
        view
        returns (bytes[] memory sigs)
    {
        sigs = new bytes[](2);
        sigs[0] = _sign(report, pks[a]);
        sigs[1] = _sign(report, pks[b]);
    }

    function _sign(MidnatOracleAnchorV2.Report memory report, uint256 pk) internal view returns (bytes memory) {
        bytes32 domainTypehash =
            keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
        bytes32 reportTypehash = keccak256(
            "PriceReport(string symbol,uint256 price,uint256 confidenceBps,uint64 observedAt,uint64 validUntil,uint64 sequence,bytes32 signerSetHash)"
        );
        bytes32 domain = keccak256(
            abi.encode(
                domainTypehash,
                keccak256(bytes("Midnat Oracle")),
                keccak256(bytes("2")),
                block.chainid,
                address(anchor)
            )
        );
        bytes32 structHash = keccak256(
            abi.encode(
                reportTypehash,
                keccak256(bytes(report.symbol)),
                report.price,
                report.confidenceBps,
                report.observedAt,
                report.validUntil,
                report.sequence,
                report.signerSetHash
            )
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", domain, structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);
        return abi.encodePacked(r, s, v);
    }

    function _sortSignerPairs() internal {
        for (uint256 i = 0; i < signers.length; i++) {
            for (uint256 j = i + 1; j < signers.length; j++) {
                if (signers[j] < signers[i]) {
                    (signers[i], signers[j]) = (signers[j], signers[i]);
                    (pks[i], pks[j]) = (pks[j], pks[i]);
                }
            }
        }
    }
}