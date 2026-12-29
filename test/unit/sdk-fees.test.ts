import { describe, expect, it } from 'vitest';
import {
  applyGasBuffer,
  classifyReceiptFinality,
  computeDefaultFees,
  computeNextBaseFee,
  maxTransactionCost,
  validateFeeOverrides,
} from '../../packages/sdk/src/index';

const parent = (baseFeePerGas: bigint, gasUsed: bigint, gasLimit = 30_000_000n) => ({ baseFeePerGas, gasUsed, gasLimit });

describe('EIP-1559 next base fee', () => {
  it('stays flat at the gas target', () => {
    expect(computeNextBaseFee(parent(8n, 15_000_000n))).toBe(8n);
  });

  it('rises by up to 12.5% at a full block (integer math)', () => {
    expect(computeNextBaseFee(parent(1_000_000_000n, 30_000_000n))).toBe(1_125_000_000n);
    // 75% full => half of max increase
    expect(computeNextBaseFee(parent(1_000_000_000n, 22_500_000n))).toBe(1_062_500_000n);
  });

  it('falls towards zero when blocks are empty', () => {
    expect(computeNextBaseFee(parent(1_000_000_000n, 0n))).toBe(875_000_000n);
    // Integer truncation: a 1-wei base fee cannot decrease (delta rounds down to zero).
    expect(computeNextBaseFee(parent(1n, 0n))).toBe(1n);
  });

  it('matches an observed QMS 8-wei parent block transition', () => {
    expect(computeNextBaseFee(parent(8n, 6_410_000n))).toBe(8n);
  });
});

describe('QMS default fees and the gasPrice trap', () => {
  it('uses 2x next base fee + priority', () => {
    const q = computeDefaultFees({ profile: 'qms-testnet', parent: parent(10_000_000_000n, 15_000_000n), priorityFeePerGas: 1_000_000_000n });
    expect(q.nextBaseFeePerGas).toBe(10_000_000_000n);
    expect(q.recommendedMaxFeePerGas).toBe(21_000_000_000n);
  });

  it('differs from eth_gasPrice when base fee is large', () => {
    const latestBase = 20_000_000_000n;
    const priority = 2_000_000_000n;
    // QMS eth_gasPrice = priority + 2 * latestBase. Using it as maxFee leaves no room for a rise.
    const qmsGasPrice = priority + 2n * latestBase;
    const p = parent(latestBase, 20_000_000n); // 66% full -> next base rises
    const q = computeDefaultFees({ profile: 'qms-testnet', parent: p, priorityFeePerGas: priority });
    expect(q.nextBaseFeePerGas).toBeGreaterThan(latestBase);
    expect(q.recommendedMaxFeePerGas).toBe(2n * q.nextBaseFeePerGas + priority);
    expect(q.recommendedMaxFeePerGas).toBeGreaterThan(qmsGasPrice);
  });
});

describe('gas buffer and cost', () => {
  it('adds 20% for a 21000 transfer', () => {
    expect(applyGasBuffer(21_000n)).toBe(25_200n);
  });
  it('rounds up for odd estimates', () => {
    expect(applyGasBuffer(28_698n)).toBe(34_438n);
    expect(applyGasBuffer(1n)).toBe(2n);
  });
  it('computes max cost including value', () => {
    expect(maxTransactionCost(25_200n, 21_000_000_000n, 1_000_000_000_000_000_000n)).toBe(1_000_529_200_000_000_000n);
  });
});

describe('fee overrides', () => {
  const base = { nextBaseFeePerGas: 10_000_000_000n, recommendedMaxFeePerGas: 21_000_000_000n, maxPriorityFeePerGas: 1_000_000_000n };
  it('accepts the recommended fee', () => {
    expect(validateFeeOverrides({ ...base, maxFeePerGas: 21_000_000_000n })).toEqual({ ok: true, warnings: [] });
  });
  it('accepts a lower viable fee but warns about headroom', () => {
    expect(validateFeeOverrides({ ...base, maxFeePerGas: 15_000_000_000n })).toEqual({ ok: true, warnings: ['BELOW_RECOMMENDED_HEADROOM'] });
  });
  it('rejects fees below the next base fee or priority', () => {
    expect(validateFeeOverrides({ ...base, maxFeePerGas: 9_000_000_000n }).code).toBe('FEE_MAX_BELOW_CURRENT_BASE');
    expect(validateFeeOverrides({ ...base, maxPriorityFeePerGas: 12_000_000_000n, maxFeePerGas: 11_000_000_000n }).code).toBe('FEE_MAX_BELOW_PRIORITY');
    expect(validateFeeOverrides({ ...base, maxPriorityFeePerGas: 6_000_000_000n, maxFeePerGas: 11_000_000_000n }).code).toBe('FEE_PRIORITY_TOO_HIGH');
    expect(validateFeeOverrides({ ...base, maxFeePerGas: -1n }).code).toBe('FEE_NEGATIVE');
  });
});

describe('explicit finality state machine', () => {
  it('is pending without a receipt', () => {
    expect(classifyReceiptFinality({ receiptBlockNumber: null, receiptStatus: null, finalizedBlockNumber: 100n })).toBe('pending');
  });
  it('is included before finalized', () => {
    expect(classifyReceiptFinality({ receiptBlockNumber: 101n, receiptStatus: 'success', finalizedBlockNumber: 100n })).toBe('included');
  });
  it('is finalized only when covered by finalized tag', () => {
    expect(classifyReceiptFinality({ receiptBlockNumber: 100n, receiptStatus: 'success', finalizedBlockNumber: 100n })).toBe('finalized');
  });
  it('keeps reverted separate even when finalized', () => {
    expect(classifyReceiptFinality({ receiptBlockNumber: 100n, receiptStatus: 'reverted', finalizedBlockNumber: 100n })).toBe('reverted');
  });
});
