/**
 * @qms-wallet/sdk — pure, key-free helpers shared by the wallet and third-party tools.
 *
 * QMS-specific behaviors live here as explicit, tested policies:
 *  - EIP-1559 next-block base fee (also matches the 48-block QMS observation in docs/qms-findings.md).
 *  - QMS default maxFeePerGas = 2 * nextBaseFee + maxPriorityFeePerGas.
 *  - Gas limit buffer of 20% for every transfer and contract call.
 *  - Explicit finality: completed only when the inclusion block is <= the `finalized` tag.
 */

export * from './pq-cost';

export type ChainProfile = 'qms-testnet' | 'standard-evm';

export const QMS_GAS_BUFFER_BPS = 2000;
export const STANDARD_GAS_BUFFER_BPS = 2000;
export const BPS_DENOMINATOR = 10000n;

export interface BlockFeeFields {
  baseFeePerGas: bigint;
  gasUsed: bigint;
  gasLimit: bigint;
}

export interface FeeQuoteInput {
  profile: ChainProfile;
  parent: BlockFeeFields;
  priorityFeePerGas: bigint;
}

export interface FeeQuoteMath {
  nextBaseFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  recommendedMaxFeePerGas: bigint;
}

/** EIP-1559 next-block base fee, integer math as used by Ethereum clients. */
export function computeNextBaseFee(parent: BlockFeeFields): bigint {
  if (parent.gasLimit <= 0n) throw new Error('gasLimit must be positive');
  if (parent.baseFeePerGas < 0n) throw new Error('baseFeePerGas must not be negative');
  const target = parent.gasLimit / 2n;
  if (target === 0n) return parent.baseFeePerGas;
  if (parent.gasUsed === target) return parent.baseFeePerGas;
  if (parent.gasUsed > target) {
    const delta = (parent.baseFeePerGas * (parent.gasUsed - target)) / target / 8n;
    return parent.baseFeePerGas + delta;
  }
  const delta = (parent.baseFeePerGas * (target - parent.gasUsed)) / target / 8n;
  return parent.baseFeePerGas > delta ? parent.baseFeePerGas - delta : 0n;
}

/** Default fee policy. QMS uses 2x the next block's base fee plus priority; standard EVM keeps the same headroom. */
export function computeDefaultFees(input: FeeQuoteInput): FeeQuoteMath {
  if (input.priorityFeePerGas < 0n) throw new Error('priority fee must not be negative');
  const nextBaseFeePerGas = computeNextBaseFee(input.parent);
  const recommendedMaxFeePerGas = 2n * nextBaseFeePerGas + input.priorityFeePerGas;
  return {
    nextBaseFeePerGas,
    maxPriorityFeePerGas: input.priorityFeePerGas,
    recommendedMaxFeePerGas,
  };
}

/** ceil(estimate * (1 + bufferBps/10000)) */
export function applyGasBuffer(estimatedGas: bigint, bufferBps: number = QMS_GAS_BUFFER_BPS): bigint {
  if (estimatedGas < 0n) throw new Error('estimatedGas must not be negative');
  if (!Number.isInteger(bufferBps) || bufferBps < 0 || bufferBps > 10000) throw new Error('invalid gas buffer');
  const bps = BigInt(bufferBps);
  return (estimatedGas * (BPS_DENOMINATOR + bps) + BPS_DENOMINATOR - 1n) / BPS_DENOMINATOR;
}

export function maxTransactionCost(gasLimit: bigint, maxFeePerGas: bigint, value: bigint = 0n): bigint {
  return gasLimit * maxFeePerGas + value;
}

export interface FeeOverrideInput {
  nextBaseFeePerGas: bigint;
  recommendedMaxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  maxFeePerGas: bigint;
}

export interface FeeOverrideCheck {
  ok: boolean;
  code?: 'FEE_NEGATIVE' | 'FEE_MAX_BELOW_CURRENT_BASE' | 'FEE_MAX_BELOW_PRIORITY' | 'FEE_PRIORITY_TOO_HIGH';
  warnings: Array<'BELOW_RECOMMENDED_HEADROOM'>;
}

/**
 * Validate user-adjusted fees. A transaction is accepted only if it can pay the next base fee plus
 * its priority fee at the current estimate; anything below 2x nextBase + priority is allowed but warned.
 */
export function validateFeeOverrides(input: FeeOverrideInput): FeeOverrideCheck {
  const { nextBaseFeePerGas, recommendedMaxFeePerGas, maxPriorityFeePerGas, maxFeePerGas } = input;
  if (maxFeePerGas < 0n || maxPriorityFeePerGas < 0n) return { ok: false, code: 'FEE_NEGATIVE', warnings: [] };
  if (maxFeePerGas < nextBaseFeePerGas) return { ok: false, code: 'FEE_MAX_BELOW_CURRENT_BASE', warnings: [] };
  if (maxFeePerGas < maxPriorityFeePerGas) return { ok: false, code: 'FEE_MAX_BELOW_PRIORITY', warnings: [] };
  if (maxFeePerGas < nextBaseFeePerGas + maxPriorityFeePerGas) return { ok: false, code: 'FEE_PRIORITY_TOO_HIGH', warnings: [] };
  const warnings: FeeOverrideCheck['warnings'] = [];
  if (maxFeePerGas < recommendedMaxFeePerGas) warnings.push('BELOW_RECOMMENDED_HEADROOM');
  return { ok: true, warnings };
}

export type FinalityStatus = 'pending' | 'included' | 'finalized' | 'reverted';

/** Explicit finality state machine: included and success is not final until covered by the finalized tag. */
export function classifyReceiptFinality(params: {
  receiptBlockNumber: bigint | null;
  receiptStatus: 'success' | 'reverted' | null;
  finalizedBlockNumber: bigint | null;
}): FinalityStatus {
  if (params.receiptBlockNumber === null || params.receiptStatus === null) return 'pending';
  if (params.receiptStatus === 'reverted') return 'reverted';
  if (params.finalizedBlockNumber !== null && params.receiptBlockNumber <= params.finalizedBlockNumber) return 'finalized';
  return 'included';
}
