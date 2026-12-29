// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import "./interfaces.sol";

/// @notice secp256k1 owner verifier. verifierData = abi.encode(owner). signature = 65-byte r||s||v.
contract ECDSAVerifier is ISignatureVerifier {
    uint256 internal constant SECP256K1_HALF_N = 0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0;

    function validate(bytes32 userOpHash, bytes calldata signature, bytes calldata verifierData) external pure returns (uint256) {
        if (signature.length != 65 || verifierData.length != 32) return 1;
        address owner = abi.decode(verifierData, (address));
        bytes32 r;
        bytes32 s;
        uint8 v;
        assembly {
            r := calldataload(signature.offset)
            s := calldataload(add(signature.offset, 32))
            v := byte(0, calldataload(add(signature.offset, 64)))
        }
        if (v < 27) v += 27;
        if (v != 27 && v != 28) return 1;
        if (uint256(s) > SECP256K1_HALF_N) return 1;
        address signer = ecrecover(userOpHash, v, r, s);
        return (signer != address(0) && signer == owner) ? 0 : 1;
    }
}
