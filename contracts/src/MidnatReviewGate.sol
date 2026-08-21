// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title Midnat Review Gate
/// @notice Independent on-chain authorization for one exact reviewed release
///         digest. The reviewer is immutable and deliberately separate from
///         deployment and launch governance.
contract MidnatReviewGate {
    error ZeroAddress();
    error ZeroDigest();
    error NotReviewer();

    address public immutable reviewer;
    mapping(bytes32 reviewDigest => bool approved) public isReviewApproved;

    event ReviewApprovalSet(bytes32 indexed reviewDigest, bool approved);

    constructor(address reviewer_) {
        if (reviewer_ == address(0)) revert ZeroAddress();
        reviewer = reviewer_;
    }

    function setReviewApproval(bytes32 reviewDigest, bool approved) external {
        if (msg.sender != reviewer) revert NotReviewer();
        if (reviewDigest == bytes32(0)) revert ZeroDigest();
        isReviewApproved[reviewDigest] = approved;
        emit ReviewApprovalSet(reviewDigest, approved);
    }
}