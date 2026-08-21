// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title Midnat Oracle Anchor
/// @notice Verifies and anchors EIP-712 signed Midnat price reports on X Layer.
///         Anyone may post reports; only reports signed by the registered oracle
///         signer are accepted. The latest report per symbol is stored and every
///         accepted report emits an event, so the full pricing history of the
///         exchange is independently auditable from the chain alone.
contract MidnatOracleAnchor {
    struct Report {
        string symbol;
        uint256 price; // 1e8 fixed point
        uint256 confidenceBps;
        uint256 timestamp; // unix seconds, signer clock
    }

    struct Anchored {
        uint256 price;
        uint256 confidenceBps;
        uint256 timestamp;
        uint256 anchoredAt; // block timestamp when accepted
    }

    event ReportAnchored(
        bytes32 indexed symbolKey,
        string symbol,
        uint256 price,
        uint256 confidenceBps,
        uint256 timestamp,
        address poster
    );
    event SignerChanged(address indexed previousSigner, address indexed newSigner);

    address public owner;
    address public signer;
    mapping(bytes32 => Anchored) public latest;
    uint256 public lastAnchorAt;
    uint256 public totalAnchored;

    // Must mirror the off-chain domain exactly. The Midnat oracle signs with
    // {name, version, chainId} and no verifyingContract, so the domain here
    // omits it as well.
    bytes32 private constant DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId)");
    bytes32 private constant REPORT_TYPEHASH =
        keccak256("PriceReport(string symbol,uint256 price,uint256 confidenceBps,uint256 timestamp)");
    bytes32 private immutable DOMAIN_SEPARATOR;

    constructor(address initialSigner) {
        require(initialSigner != address(0), "signer required");
        owner = msg.sender;
        signer = initialSigner;
        DOMAIN_SEPARATOR = keccak256(
            abi.encode(
                DOMAIN_TYPEHASH,
                keccak256(bytes("Midnat Oracle")),
                keccak256(bytes("1")),
                block.chainid
            )
        );
    }

    function setSigner(address newSigner) external {
        require(msg.sender == owner, "owner only");
        require(newSigner != address(0), "signer required");
        emit SignerChanged(signer, newSigner);
        signer = newSigner;
    }

    function digestOf(Report calldata report) public view returns (bytes32) {
        bytes32 structHash = keccak256(
            abi.encode(
                REPORT_TYPEHASH,
                keccak256(bytes(report.symbol)),
                report.price,
                report.confidenceBps,
                report.timestamp
            )
        );
        return keccak256(abi.encodePacked("\x19\x01", DOMAIN_SEPARATOR, structHash));
    }

    function verify(Report calldata report, bytes calldata signature) public view returns (bool) {
        if (signature.length != 65) return false;
        bytes32 r;
        bytes32 s;
        uint8 v;
        // solhint-disable-next-line no-inline-assembly
        assembly {
            r := calldataload(signature.offset)
            s := calldataload(add(signature.offset, 32))
            v := byte(0, calldataload(add(signature.offset, 64)))
        }
        if (v < 27) v += 27;
        address recovered = ecrecover(digestOf(report), v, r, s);
        return recovered != address(0) && recovered == signer;
    }

    /// @notice Anchor a batch of signed reports. Reverts if any report fails
    ///         verification: a batch is either fully trustworthy or rejected.
    function anchorReports(Report[] calldata reports, bytes[] calldata signatures) external {
        require(reports.length == signatures.length, "length mismatch");
        require(reports.length > 0, "empty batch");
        for (uint256 i = 0; i < reports.length; i++) {
            require(verify(reports[i], signatures[i]), "bad signature");
            bytes32 key = keccak256(bytes(reports[i].symbol));
            Anchored storage prev = latest[key];
            require(reports[i].timestamp >= prev.timestamp, "stale report");
            latest[key] = Anchored({
                price: reports[i].price,
                confidenceBps: reports[i].confidenceBps,
                timestamp: reports[i].timestamp,
                anchoredAt: block.timestamp
            });
            emit ReportAnchored(
                key,
                reports[i].symbol,
                reports[i].price,
                reports[i].confidenceBps,
                reports[i].timestamp,
                msg.sender
            );
        }
        lastAnchorAt = block.timestamp;
        totalAnchored += reports.length;
    }

    function latestFor(string calldata symbol) external view returns (Anchored memory) {
        return latest[keccak256(bytes(symbol))];
    }
}
