// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @notice Test-only ERC20 with configurable decimals, standing in for
///         USD\u20AE0 (6 decimals) and for high-decimal collateral fixtures.
contract MockERC20 is ERC20 {
    uint8 private immutable _dec;

    constructor(string memory name_, string memory symbol_, uint8 dec_) ERC20(name_, symbol_) {
        _dec = dec_;
    }

    function decimals() public view override returns (uint8) {
        return _dec;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// @notice Fee-on-transfer variant: burns feeBps of every transfer. Used to
///         prove the clearing house credits actual received amounts only.
contract FeeOnTransferERC20 is ERC20 {
    uint8 private immutable _dec;
    uint256 public immutable feeBps;

    constructor(uint8 dec_, uint256 feeBps_) ERC20("FeeToken", "FEE") {
        _dec = dec_;
        feeBps = feeBps_;
    }

    function decimals() public view override returns (uint8) {
        return _dec;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function _update(address from, address to, uint256 value) internal override {
        if (from != address(0) && to != address(0) && value > 0) {
            uint256 fee = (value * feeBps) / 10_000;
            if (fee > 0) {
                super._update(from, address(0xdead), fee);
                value -= fee;
            }
        }
        super._update(from, to, value);
    }
}
