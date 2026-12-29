// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import "./IPQVerifier.sol";

/// @notice Registry for post-quantum verifier modules, keyed by an opaque `schemeId` to be assigned when QMS
///         publishes its account-level PQ scheme. No scheme id, algorithm, precompile or gas value is hardcoded.
/// @dev Deploying this registry does not enable any PQ verification; it starts empty. Only the owner (testnet
///      deployer / future governance) can register or remove verifier modules.
contract PQVerifierRegistry {
    address public owner;
    mapping(bytes32 => address) private _verifiers;

    event VerifierRegistered(bytes32 indexed schemeId, address indexed verifier);
    event VerifierRemoved(bytes32 indexed schemeId, address indexed verifier);

    error Unauthorized();
    error ZeroSchemeId();
    error ZeroVerifier();
    error InvalidVerifier();

    constructor() {
        owner = msg.sender;
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert Unauthorized();
        _;
    }

    /// @notice Register a verifier for a QMS-published scheme id. A zero scheme id is reserved for "unregistered".
    function registerVerifier(bytes32 schemeId, address verifier) external onlyOwner {
        if (schemeId == bytes32(0)) revert ZeroSchemeId();
        if (verifier == address(0)) revert ZeroVerifier();
        // A verifier must expose ERC-165-free minimal interface functions; staticcall schemeId() to reject EOAs and reverting stubs.
        (bool ok, bytes memory ret) = verifier.staticcall(abi.encodeWithSelector(IPQVerifier.schemeId.selector));
        if (!ok || ret.length != 32) revert InvalidVerifier();
        _verifiers[schemeId] = verifier;
        emit VerifierRegistered(schemeId, verifier);
    }

    /// @notice Remove a verifier (for example after a scheme migration). Unknown ids are a no-op.
    function removeVerifier(bytes32 schemeId) external onlyOwner {
        address previous = _verifiers[schemeId];
        if (previous == address(0)) return;
        delete _verifiers[schemeId];
        emit VerifierRemoved(schemeId, previous);
    }

    /// @notice Returns the registered verifier address, or address(0) when the scheme is not enabled.
    function verifierOf(bytes32 schemeId) external view returns (address) {
        return _verifiers[schemeId];
    }

    /// @notice True only when `verifier` is the currently registered module for `schemeId`.
    function isRegistered(bytes32 schemeId, address verifier) external view returns (bool) {
        return schemeId != bytes32(0) && verifier != address(0) && _verifiers[schemeId] == verifier;
    }
}
