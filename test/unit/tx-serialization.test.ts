import { describe, expect, it } from 'vitest';
import { parseTransaction, recoverTransactionAddress } from 'viem';
import { deriveAccountInfo, Keyring } from '../../src/background/keyring';

// Public Hardhat/Anvil test mnemonic. TEST ONLY — never use for real funds.
const TEST_MNEMONIC = 'test test test test test test test test test test test junk';
const RECIPIENT = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';

describe('EIP-1559 transaction serialization through the keyring', () => {
  it('signs a type-2 transfer with the requested QMS chain id, fees, nonce and gas values', async () => {
    const keyring = new Keyring();
    keyring.unlock(TEST_MNEMONIC);
    const raw = await keyring.signTransaction(0, {
      type: 'eip1559',
      chainId: 19480,
      nonce: 7,
      maxFeePerGas: 3_000_000_000n,
      maxPriorityFeePerGas: 1_000_000_000n,
      gas: 25_200n,
      to: RECIPIENT,
      value: 500_000_000_000_000_000n,
      data: '0x',
    });
    expect(raw.startsWith('0x02')).toBe(true);
    const parsed = parseTransaction(raw);
    expect(parsed.type).toBe('eip1559');
    expect(Number(parsed.chainId)).toBe(19480);
    expect(Number(parsed.nonce)).toBe(7);
    expect(parsed.gas).toBe(25_200n);
    expect(parsed.maxFeePerGas).toBe(3_000_000_000n);
    expect(parsed.maxPriorityFeePerGas).toBe(1_000_000_000n);
    expect(parsed.to?.toLowerCase()).toBe(RECIPIENT.toLowerCase());
    expect(parsed.value).toBe(500_000_000_000_000_000n);
    expect(parsed.data ?? '0x').toBe('0x');
    const recovered = await recoverTransactionAddress({ serializedTransaction: raw as `0x02${string}` });
    expect(recovered.toLowerCase()).toBe(deriveAccountInfo(TEST_MNEMONIC, 0).address.toLowerCase());
  });

  it('serializes calldata and can be recovered from a different account index', async () => {
    const keyring = new Keyring();
    keyring.unlock(TEST_MNEMONIC);
    const data = '0xa9059cbb00000000000000000000000070997970c51812dc3a010c7d01b50e0d17dc79c80000000000000000000000000000000000000000000000000000000000000001';
    const raw = await keyring.signTransaction(1, {
      type: 'eip1559', chainId: 19480, nonce: 0, maxFeePerGas: 2_000_000_000n, maxPriorityFeePerGas: 500_000_000n,
      gas: 60_000n, to: RECIPIENT, value: 0n, data,
    });
    const parsed = parseTransaction(raw);
    expect(parsed.data).toBe(data);
    const recovered = await recoverTransactionAddress({ serializedTransaction: raw as `0x02${string}` });
    expect(recovered.toLowerCase()).toBe(deriveAccountInfo(TEST_MNEMONIC, 1).address.toLowerCase());
  });

  it('does not silently create a type-3 transaction when asked for an unsupported type', async () => {
    const keyring = new Keyring();
    keyring.unlock(TEST_MNEMONIC);
    await expect(
      keyring.signTransaction(0, {
        type: 'eip4844', chainId: 19480, nonce: 0, maxFeePerGas: 2n, maxPriorityFeePerGas: 1n, gas: 21000n,
        to: RECIPIENT, value: 0n, maxFeePerBlobGas: 1n, blobVersionedHashes: ['0x01' + '11'.repeat(31)],
      }),
    ).rejects.toThrow();
  });
});
