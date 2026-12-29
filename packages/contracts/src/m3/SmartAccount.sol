// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import "./interfaces.sol";

/// @notice Minimal ERC-4337 v0.8 smart account with a pluggable signature verifier.
/// @dev Used both behind CREATE2 (factory) and directly as an EIP-7702 delegation target.
///      `entryPoint` is immutable, so the code works when executed in an EOA's storage context.
contract SmartAccount is IAccount {
    address public immutable entryPoint;
    address public verifier;
    bytes public verifierData;
    bool public initialized;

    constructor(address _entryPoint) {
        require(_entryPoint != address(0), "entryPoint");
        entryPoint = _entryPoint;
    }

    /// @notice One-time initialization for factory accounts and EIP-7702-delegated EOAs.
    function initialize(address _verifier, bytes calldata _verifierData) external {
        require(!initialized, "already initialized");
        require(_verifier != address(0), "verifier");
        initialized = true;
        verifier = _verifier;
        verifierData = _verifierData;
    }

    function validateUserOp(PackedUserOperation calldata userOp, bytes32 userOpHash, uint256 missingAccountFunds)
        external
        override
        returns (uint256 validationData)
    {
        require(msg.sender == entryPoint, "only EntryPoint");
        require(initialized, "not initialized");
        validationData = ISignatureVerifier(verifier).validate(userOpHash, userOp.signature, verifierData);
        if (missingAccountFunds > 0) {
            // Self-funded fallback when no paymaster is used. Failure is reported by the EntryPoint.
            (bool ok,) = payable(msg.sender).call{value: missingAccountFunds}("");
            ok;
        }
    }

    /// @notice Execute a call from the account. Allowed from the EntryPoint (UserOp) or the account itself.
    function execute(address dest, uint256 value, bytes calldata func) external {
        require(msg.sender == entryPoint || msg.sender == address(this), "only EntryPoint or self");
        (bool ok, bytes memory ret) = dest.call{value: value}(func);
        if (!ok) {
            if (ret.length > 0) assembly { revert(add(ret, 32), mload(ret)) }
            revert("execution failed");
        }
    }

    /// @notice ERC-1271 contract signature validation using the same verifier module.
    function isValidSignature(bytes32 hash, bytes calldata signature) external view returns (bytes4) {
        if (!initialized) return 0xffffffff;
        return ISignatureVerifier(verifier).validate(hash, signature, verifierData) == 0 ? bytes4(0x1626ba7e) : bytes4(0xffffffff);
    }

    receive() external payable {}
}
