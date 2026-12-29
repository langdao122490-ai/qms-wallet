// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import "./SmartAccount.sol";

/// @notice CREATE2 factory for SmartAccount. initCode = abi.encodePacked(address(factory), abi.encodeCall(createAccount,(verifier, verifierData, salt))).
contract SmartAccountFactory {
    address public immutable entryPoint;

    constructor(address _entryPoint) {
        require(_entryPoint != address(0), "entryPoint");
        entryPoint = _entryPoint;
    }

    function getAddress(address verifier, bytes calldata verifierData, uint256 salt) external view returns (address) {
        bytes32 initHash = keccak256(abi.encodePacked(type(SmartAccount).creationCode, abi.encode(entryPoint)));
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), bytes32(salt), initHash)))));
    }

    function createAccount(address verifier, bytes calldata verifierData, uint256 salt) external returns (SmartAccount account) {
        account = new SmartAccount{salt: bytes32(salt)}(entryPoint);
        account.initialize(verifier, verifierData);
    }
}
