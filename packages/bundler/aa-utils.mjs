// Pure helpers for ERC-4337 v0.8 packed user operations, WebAuthn challenges and P-256 DER signatures.
import crypto from 'node:crypto';

export const P256_ORDER = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;

export function packUint128Pair(high, low) {
  if (BigInt(high) >= 1n << 128n || BigInt(low) >= 1n << 128n || BigInt(high) < 0n || BigInt(low) < 0n) throw new Error('uint128 overflow');
  const a = BigInt(high).toString(16).padStart(32, '0');
  const b = BigInt(low).toString(16).padStart(32, '0');
  return `0x${a}${b}`;
}

export function packAccountGasLimits(verificationGasLimit, callGasLimit) {
  return packUint128Pair(verificationGasLimit, callGasLimit);
}

/** gasFees = maxPriorityFeePerGas (high 128 bits) || maxFeePerGas (low 128 bits). */
export function packGasFees(maxPriorityFeePerGas, maxFeePerGas) {
  return packUint128Pair(maxPriorityFeePerGas, maxFeePerGas);
}

export function packPaymasterAndData(paymaster, verificationGasLimit, postOpGasLimit, data = '0x') {
  // ERC-4337 v0.8: paymaster (20) || paymasterVerificationGasLimit (uint128, 16 bytes) || paymasterPostOpGasLimit (uint128, 16 bytes) || data.
  if (BigInt(verificationGasLimit) >= 1n << 128n || BigInt(postOpGasLimit) >= 1n << 128n) throw new Error('paymaster gas uint128 overflow');
  const v = BigInt(verificationGasLimit).toString(16).padStart(32, '0');
  const p = BigInt(postOpGasLimit).toString(16).padStart(32, '0');
  return `${paymaster.toLowerCase()}${v}${p}${data.slice(2)}`;
}

export function base64UrlEncode(bytes) {
  const buf = Buffer.from(bytes);
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function base64UrlDecode(text) {
  const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4);
  return new Uint8Array(Buffer.from(padded, 'base64'));
}

/** Parses a DER-encoded ECDSA signature into fixed 32-byte r and s. */
export function parseDerSignature(der) {
  const buf = Buffer.from(der);
  let offset = 0;
  if (buf[offset++] !== 0x30) throw new Error('Invalid DER signature (sequence)');
  let seqLen = buf[offset++];
  if (seqLen & 0x80) { const n = seqLen & 0x7f; seqLen = 0; for (let i = 0; i < n; i++) seqLen = (seqLen << 8) | buf[offset++]; }
  if (buf[offset++] !== 0x02) throw new Error('Invalid DER signature (r)');
  const rLen = buf[offset++];
  let r = buf.subarray(offset, offset + rLen); offset += rLen;
  if (buf[offset++] !== 0x02) throw new Error('Invalid DER signature (s)');
  const sLen = buf[offset++];
  let s = buf.subarray(offset, offset + sLen);
  while (r.length > 32 && r[0] === 0) r = r.subarray(1);
  while (s.length > 32 && s[0] === 0) s = s.subarray(1);
  if (r.length > 32 || s.length > 32) throw new Error('Invalid DER signature length');
  return { r: `0x${Buffer.from(r).toString('hex').padStart(64, '0')}`, s: `0x${Buffer.from(s).toString('hex').padStart(64, '0')}` };
}

/** Converts a P-256 private scalar into the uncompressed public key coordinates (x, y). */
export function buildAuthenticatorData(rpId, { flags = 0x05, signCount = 0 } = {}) {
  const rpHash = crypto.createHash('sha256').update(rpId).digest();
  const tail = Buffer.alloc(5);
  tail[0] = flags;
  tail.writeUInt32BE(signCount >>> 0, 1);
  return new Uint8Array(Buffer.concat([rpHash, tail]));
}

export function buildClientDataJSON(challengeBase64Url, { type = 'webauthn.get', origin = 'https://qms.test' } = {}) {
  return new TextEncoder().encode(JSON.stringify({ type, challenge: challengeBase64Url, origin, crossOrigin: false }));
}

export function toRpcUserOp(op) {
  return {
    sender: op.sender,
    nonce: `0x${BigInt(op.nonce).toString(16)}`,
    initCode: op.initCode,
    callData: op.callData,
    accountGasLimits: op.accountGasLimits,
    preVerificationGas: `0x${BigInt(op.preVerificationGas).toString(16)}`,
    gasFees: op.gasFees,
    paymasterAndData: op.paymasterAndData,
    signature: op.signature,
  };
}
