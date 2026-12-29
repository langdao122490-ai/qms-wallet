// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import "./IPQVerifier.sol";

/// @notice Placeholder only. Always reverts with PQ_NOT_CONFIGURED; it implements no post-quantum algorithm.
/// @dev Must never be registered as an active verifier or described as PQ support.
contract PQVerifierStub is IPQVerifier {
    error PQ_NOT_CONFIGURED();

    function schemeId() external pure override returns (bytes32) {
        revert PQ_NOT_CONFIGURED();
    }

    function verify(bytes32, bytes calldata, bytes calldata) external pure override returns (bool) {
        revert PQ_NOT_CONFIGURED();
    }

    function validate(bytes32, bytes calldata, bytes calldata) external pure override returns (uint256) {
        revert PQ_NOT_CONFIGURED();
    }
}
