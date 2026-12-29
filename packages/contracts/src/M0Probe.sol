// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title M0Probe
/// @notice Tiny QMS Testnet probe contract used by the M0 scripts only.
///         It has no owner, no funds and no upgradeability; anyone can call it.
///         Deployed normally (CREATE) and also used as the EIP-7702 delegation target.
contract M0Probe {
    uint256 public value;

    event ValueChanged(uint256 indexed previousValue, uint256 indexed newValue, address indexed caller);

    function setValue(uint256 newValue) external {
        uint256 previousValue = value;
        value = newValue;
        emit ValueChanged(previousValue, newValue, msg.sender);
    }

    function increment() external returns (uint256 newValue) {
        uint256 previousValue = value;
        newValue = previousValue + 1;
        value = newValue;
        emit ValueChanged(previousValue, newValue, msg.sender);
    }
}
