// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";

/// @title Midnat Oracle Anchor V2
/// @notice Immutable threshold-signer oracle for value-bearing deployments.
///         Reports are bound to this exact contract by EIP-712, advance by an
///         exact per-market sequence, expire explicitly, and require signatures
///         from a sorted quorum of distinct approved operators.
///
/// @dev Signer rotation intentionally requires a new anchor and clearing-house
///      release. That makes an oracle authority change visible in bytecode,
///      deployment manifests, and the independent-review digest instead of
///      allowing one privileged transaction to replace the trust root.
contract MidnatOracleAnchorV2 {
    using ECDSA for bytes32;

    uint256 public constant MAX_SIGNERS = 16;
    uint256 public constant MAX_BATCH_SIZE = 32;
    uint256 public constant MAX_FUTURE_SKEW = 60;
    uint256 public constant MAX_REPORT_VALIDITY = 5 minutes;

    struct Report {
        string symbol;
        uint256 price; // 1e8 fixed point
        uint256 confidenceBps;
        uint64 observedAt; // source observation time
        uint64 validUntil; // last chain second at which it may be anchored
        uint64 sequence; // exactly previous + 1 for this symbol
        bytes32 signerSetHash;
    }

    /// @dev Exact field layout retained for IMidnatOracleAnchor compatibility.
    struct Anchored {
        uint256 price;
        uint256 confidenceBps;
        uint256 timestamp;
        uint256 anchoredAt;
    }

    struct ReportMeta {
        uint64 sequence;
        bytes32 reportHash;
    }

    error BadSignerSet();
    error BadThreshold();
    error BadBatch();
    error BadReport();
    error BadSignerSetHash();
    error BadSequence();
    error StaleObservation();
    error ReportExpired();
    error ReportTooFarAhead();
    error ValidityWindowTooLong();
    error NotEnoughSignatures();
    error SignaturesNotSorted();
    error UnauthorizedSigner();

    event ReportAnchoredV2(
        bytes32 indexed symbolKey,
        string symbol,
        uint256 price,
        uint256 confidenceBps,
        uint64 observedAt,
        uint64 validUntil,
        uint64 sequence,
        bytes32 reportHash,
        address poster
    );

    bytes32 private constant DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 private constant REPORT_TYPEHASH = keccak256(
        "PriceReport(string symbol,uint256 price,uint256 confidenceBps,uint64 observedAt,uint64 validUntil,uint64 sequence,bytes32 signerSetHash)"
    );
    bytes32 private immutable DOMAIN_SEPARATOR;

    uint8 public immutable threshold;
    bytes32 public immutable signerSetHash;
    address[] private _signers;
    mapping(address => bool) public isSigner;
    mapping(bytes32 => Anchored) public latest;
    mapping(bytes32 => ReportMeta) public latestMeta;
    uint256 public lastAnchorAt;
    uint256 public totalAnchored;

    /// @param initialSigners Strictly ascending signer addresses. Requiring a
    ///        canonical order makes the signer-set hash reproducible off-chain.
    constructor(address[] memory initialSigners, uint8 threshold_) {
        uint256 count = initialSigners.length;
        if (count == 0 || count > MAX_SIGNERS) revert BadSignerSet();
        if (threshold_ == 0 || threshold_ > count) revert BadThreshold();

        address previous;
        for (uint256 i = 0; i < count; i++) {
            address signer = initialSigners[i];
            if (signer == address(0) || signer <= previous) revert BadSignerSet();
            isSigner[signer] = true;
            _signers.push(signer);
            previous = signer;
        }

        threshold = threshold_;
        signerSetHash = keccak256(abi.encode(initialSigners, threshold_));
        DOMAIN_SEPARATOR = keccak256(
            abi.encode(
                DOMAIN_TYPEHASH,
                keccak256(bytes("Midnat Oracle")),
                keccak256(bytes("2")),
                block.chainid,
                address(this)
            )
        );
    }

    function signerCount() external view returns (uint256) {
        return _signers.length;
    }

    function signerAt(uint256 index) external view returns (address) {
        return _signers[index];
    }

    function domainSeparator() external view returns (bytes32) {
        return DOMAIN_SEPARATOR;
    }

    function digestOf(Report calldata report) public view returns (bytes32) {
        bytes32 structHash = keccak256(
            abi.encode(
                REPORT_TYPEHASH,
                keccak256(bytes(report.symbol)),
                report.price,
                report.confidenceBps,
                report.observedAt,
                report.validUntil,
                report.sequence,
                report.signerSetHash
            )
        );
        return keccak256(abi.encodePacked("\x19\x01", DOMAIN_SEPARATOR, structHash));
    }

    function verify(Report calldata report, bytes[] calldata signatures) public view returns (bool) {
        if (signatures.length < threshold || signatures.length > _signers.length) {
            revert NotEnoughSignatures();
        }
        bytes32 digest = digestOf(report);
        address previous;
        for (uint256 i = 0; i < signatures.length; i++) {
            address recovered = digest.recover(signatures[i]);
            if (!isSigner[recovered]) revert UnauthorizedSigner();
            if (recovered <= previous) revert SignaturesNotSorted();
            previous = recovered;
        }
        return true;
    }

    /// @notice Atomically anchor a bounded batch of quorum-signed reports.
    function anchorReports(Report[] calldata reports, bytes[][] calldata signatures) external {
        uint256 count = reports.length;
        if (count == 0 || count > MAX_BATCH_SIZE || count != signatures.length) revert BadBatch();

        for (uint256 i = 0; i < count; i++) {
            Report calldata report = reports[i];
            if (bytes(report.symbol).length == 0 || bytes(report.symbol).length > 32) revert BadReport();
            if (report.price == 0 || report.confidenceBps > 10_000) revert BadReport();
            if (report.signerSetHash != signerSetHash) revert BadSignerSetHash();
            if (report.observedAt > block.timestamp + MAX_FUTURE_SKEW) revert ReportTooFarAhead();
            if (report.validUntil < block.timestamp || report.validUntil < report.observedAt) revert ReportExpired();
            if (uint256(report.validUntil) > uint256(report.observedAt) + MAX_REPORT_VALIDITY) {
                revert ValidityWindowTooLong();
            }

            bytes32 key = keccak256(bytes(report.symbol));
            Anchored storage previous = latest[key];
            ReportMeta storage previousMeta = latestMeta[key];
            if (report.sequence != previousMeta.sequence + 1) revert BadSequence();
            if (report.observedAt <= previous.timestamp) revert StaleObservation();

            verify(report, signatures[i]);
            bytes32 reportHash = digestOf(report);
            latest[key] = Anchored({
                price: report.price,
                confidenceBps: report.confidenceBps,
                timestamp: report.observedAt,
                anchoredAt: block.timestamp
            });
            latestMeta[key] = ReportMeta({sequence: report.sequence, reportHash: reportHash});

            emit ReportAnchoredV2(
                key,
                report.symbol,
                report.price,
                report.confidenceBps,
                report.observedAt,
                report.validUntil,
                report.sequence,
                reportHash,
                msg.sender
            );
        }

        lastAnchorAt = block.timestamp;
        totalAnchored += count;
    }

    function latestFor(string calldata symbol) external view returns (Anchored memory) {
        return latest[keccak256(bytes(symbol))];
    }
}