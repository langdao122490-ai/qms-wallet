/**
 * Generic post-quantum verification cost hook (M4 interface-only stage).
 *
 * QMS has NOT published its account-level PQ scheme (algorithm, key/signature sizes, verification gas, precompile).
 * This module therefore contains NO algorithm parameters and NO defaults for them. Callers must pass every value
 * explicitly once QMS publishes a scheme; until then `getPublishedPQScheme()` throws by design.
 */

export const PQ_SCHEME_STATUS = 'awaiting-qms-specification' as const;

export interface PQVerificationOverheadInput {
  /** Opaque PQ signature size in bytes (from the QMS-published scheme). */
  signatureBytes: number;
  /** Opaque PQ public key size in bytes (from the QMS-published scheme). */
  publicKeyBytes: number;
  /** Gas cost per calldata byte to use; the integrator supplies the value. */
  calldataGasPerByte: bigint;
  /** Verification gas for the concrete verifier or QMS precompile, measured for the published scheme. */
  verificationGas: bigint;
  /** Any other UserOperation gas overhead caused by the PQ path (defaults to zero). */
  otherUserOpGas?: bigint;
}

export interface PQVerificationOverhead {
  schemeStatus: typeof PQ_SCHEME_STATUS;
  calldataGas: bigint;
  verificationGas: bigint;
  otherUserOpGas: bigint;
  totalAdditionalGas: bigint;
  note: string;
}

/**
 * Estimate the additional UserOperation gas of a PQ signature path from explicit, caller-supplied values.
 * This is a hook for future fee estimation; it does not claim any current QMS parameters.
 */
export function estimatePQVerificationOverhead(input: PQVerificationOverheadInput): PQVerificationOverhead {
  const { signatureBytes, publicKeyBytes, calldataGasPerByte, verificationGas, otherUserOpGas = 0n } = input;
  if (!Number.isSafeInteger(signatureBytes) || signatureBytes < 0) throw new Error('signatureBytes must be a non-negative integer');
  if (!Number.isSafeInteger(publicKeyBytes) || publicKeyBytes < 0) throw new Error('publicKeyBytes must be a non-negative integer');
  if (calldataGasPerByte < 0n || verificationGas < 0n || otherUserOpGas < 0n) throw new Error('gas values must not be negative');
  const calldataGas = BigInt(signatureBytes + publicKeyBytes) * calldataGasPerByte;
  return {
    schemeStatus: PQ_SCHEME_STATUS,
    calldataGas,
    verificationGas,
    otherUserOpGas,
    totalAdditionalGas: calldataGas + verificationGas + otherUserOpGas,
    note: 'Caller-supplied inputs only; QMS account-level PQ scheme is not yet published. Do not treat these values as QMS parameters.',
  };
}

/** Always throws until QMS publishes a concrete account-level PQ scheme. */
export function getPublishedPQScheme(): never {
  throw new Error('No QMS account-level PQ scheme is published (status: awaiting-qms-specification); do not hardcode algorithm parameters, precompile addresses or scheme IDs.');
}
