// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import "./interfaces.sol";

/// @notice WebAuthn / P-256 passkey verifier using the EIP-7951 precompile at 0x100 (verified live on QMS Testnet).
/// @dev verifierData = x (32 bytes) || y (32 bytes) of the credential public key.
///      signature = abi.encode(bytes authenticatorData, bytes clientDataJSON, bytes32 r, bytes32 s).
///      The challenge in clientDataJSON must be base64url(userOpHash) without padding, and the UP flag must be set.
contract PasskeyVerifier is ISignatureVerifier {
    uint256 internal constant P256_VERIFY_GAS = 6900;

    function validate(bytes32 userOpHash, bytes calldata signature, bytes calldata verifierData) external view returns (uint256) {
        if (verifierData.length != 64) return 1;
        bytes32 x;
        bytes32 y;
        assembly {
            x := calldataload(verifierData.offset)
            y := calldataload(add(verifierData.offset, 32))
        }
        (bytes memory authData, bytes memory clientDataJSON, bytes32 r, bytes32 s) = abi.decode(signature, (bytes, bytes, bytes32, bytes32));
        if (authData.length < 37) return 1;
        // WebAuthn UP (user present) flag is bit 0 of the flags byte.
        if ((uint8(authData[32]) & 0x01) == 0) return 1;
        if (!_contains(clientDataJSON, _challengeKey(userOpHash))) return 1;
        bytes32 digest = sha256(abi.encodePacked(authData, sha256(clientDataJSON)));
        (bool ok, bytes memory ret) = address(0x100).staticcall{gas: P256_VERIFY_GAS + 5000}(abi.encodePacked(digest, r, s, x, y));
        if (!ok || ret.length != 32 || abi.decode(ret, (uint256)) != 1) return 1;
        return 0;
    }

    /// @dev Returns the exact JSON fragment `"challenge":"<base64url(userOpHash)>"`.
    function _challengeKey(bytes32 userOpHash) internal pure returns (bytes memory) {
        bytes memory b64 = _base64Url(abi.encodePacked(userOpHash));
        return abi.encodePacked('"challenge":"', b64, '"');
    }

    function _base64Url(bytes memory data) internal pure returns (bytes memory) {
        bytes memory table = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
        uint256 len = data.length;
        uint256 rem = len % 3;
        // Base64url without padding: 4 chars per full 3-byte group, plus 2 (rem 1) or 3 (rem 2) chars.
        uint256 outLen = (len / 3) * 4 + (rem == 0 ? 0 : rem + 1);
        bytes memory out = new bytes(outLen);
        uint256 i;
        uint256 j;
        for (; i + 3 <= len; i += 3) {
            uint256 n = (uint256(uint8(data[i])) << 16) | (uint256(uint8(data[i + 1])) << 8) | uint256(uint8(data[i + 2]));
            out[j++] = table[(n >> 18) & 63];
            out[j++] = table[(n >> 12) & 63];
            out[j++] = table[(n >> 6) & 63];
            out[j++] = table[n & 63];
        }
        if (rem == 1) {
            uint256 n = uint256(uint8(data[i])) << 16;
            out[j++] = table[(n >> 18) & 63];
            out[j++] = table[(n >> 12) & 63];
        } else if (rem == 2) {
            uint256 n = (uint256(uint8(data[i])) << 16) | (uint256(uint8(data[i + 1])) << 8);
            out[j++] = table[(n >> 18) & 63];
            out[j++] = table[(n >> 12) & 63];
            out[j++] = table[(n >> 6) & 63];
        }
        return out;
    }

    function _contains(bytes memory haystack, bytes memory needle) internal pure returns (bool) {
        if (needle.length == 0) return true;
        if (haystack.length < needle.length) return false;
        for (uint256 i = 0; i <= haystack.length - needle.length; i++) {
            bool match_ = true;
            for (uint256 j = 0; j < needle.length; j++) {
                if (haystack[i + j] != needle[j]) {
                    match_ = false;
                    break;
                }
            }
            if (match_) return true;
        }
        return false;
    }
}
