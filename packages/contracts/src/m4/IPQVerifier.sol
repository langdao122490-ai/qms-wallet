// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import "../m3/interfaces.sol";

/// @notice Post-quantum signature verifier module interface (M4 interface-only stage).
/// @dev Deliberately contains NO algorithm, key/signature encoding, gas constant, precompile address or scheme id.
///      QMS has not published the account-level PQ scheme; nothing in this repository may assume one.
///      `verifierData` carries the opaque public key bytes; `signature` carries the opaque signature bytes.
///      `validate` follows ERC-4337 validationData semantics used by ISignatureVerifier (0 = valid, 1 = invalid).
interface IPQVerifier is ISignatureVerifier {
    /// @notice Opaque identifier assigned when QMS publishes a scheme; no concrete value is defined here.
    function schemeId() external view returns (bytes32);

    /// @notice Verify an opaque signature over `digest` under an opaque public key.
    function verify(bytes32 digest, bytes calldata publicKey, bytes calldata signature) external view returns (bool);
}

/// @notice Convenience base for concrete verifiers that QMS may specify in the future.
/// @dev Still algorithm-agnostic; it only adapts `verify` to the existing ISignatureVerifier.validate signature.
abstract contract PQVerifierBase is IPQVerifier {
    function validate(bytes32 userOpHash, bytes calldata signature, bytes calldata verifierData) external view override returns (uint256) {
        return this.verify(userOpHash, verifierData, signature) ? 0 : 1;
    }
}
