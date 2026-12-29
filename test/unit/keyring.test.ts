import { describe, expect, it } from 'vitest';
import { privateKeyToAccount } from 'viem/accounts';
import { verifyMessage, verifyTypedData } from 'viem';
import {
  DERIVATION_PATH_PREFIX,
  deriveAccountInfo,
  derivePrivateKey,
  generateMnemonicPhrase,
  isValidMnemonic,
  Keyring,
  normalizeMnemonic,
} from '../../src/background/keyring';

// Public Hardhat/Anvil test mnemonic. TEST ONLY — never use for real funds.
const TEST_MNEMONIC = 'test test test test test test test test test test test junk';

describe('BIP39 / BIP32 derivation', () => {
  it('derives the well-known BIP44 test vector accounts', () => {
    expect(DERIVATION_PATH_PREFIX).toBe("m/44'/60'/0'/0");
    expect(deriveAccountInfo(TEST_MNEMONIC, 0).address).toBe('0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266');
    expect(deriveAccountInfo(TEST_MNEMONIC, 1).address).toBe('0x70997970C51812dc3A010C7d01b50e0d17dc79C8');
    expect(deriveAccountInfo(TEST_MNEMONIC, 2).address).toBe('0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC');
  });

  it('generates valid 12- and 24-word phrases', () => {
    const m12 = generateMnemonicPhrase(12);
    const m24 = generateMnemonicPhrase(24);
    expect(m12.split(' ')).toHaveLength(12);
    expect(m24.split(' ')).toHaveLength(24);
    expect(isValidMnemonic(m12)).toBe(true);
    expect(isValidMnemonic(m24)).toBe(true);
    expect(m12).not.toBe(generateMnemonicPhrase(12));
  });

  it('rejects invalid checksum and normalizes whitespace/case', () => {
    expect(isValidMnemonic('test test test test test test test test test test test test')).toBe(false);
    expect(normalizeMnemonic('  TEST   test\ntest ')).toBe('test test test');
  });

  it('derives different keys for different indices and paths are stable', () => {
    expect(derivePrivateKey(TEST_MNEMONIC, 0)).not.toBe(derivePrivateKey(TEST_MNEMONIC, 1));
    expect(derivePrivateKey(TEST_MNEMONIC, 0)).toBe(derivePrivateKey(normalizeMnemonic(TEST_MNEMONIC), 0));
  });
});

describe('Keyring signing (background-only in production)', () => {
  it('unlocks, signs EIP-191 raw messages and locks', async () => {
    const keyring = new Keyring();
    expect(keyring.isUnlocked).toBe(false);
    keyring.unlock(TEST_MNEMONIC);
    expect(keyring.isUnlocked).toBe(true);
    expect(keyring.word(0)).toBe('test');
    const raw = '0x68656c6c6f';
    const sig = await keyring.signMessage(0, raw);
    const ok = await verifyMessage({ address: deriveAccountInfo(TEST_MNEMONIC, 0).address, message: { raw }, signature: sig });
    expect(ok).toBe(true);
    keyring.lock();
    expect(keyring.isUnlocked).toBe(false);
    expect(() => keyring.word(0)).toThrowError(/locked/i);
    await expect(keyring.signMessage(0, raw)).rejects.toMatchObject({ code: 'LOCKED' });
  });

  it('signs EIP-712 typed data and accepts EIP712Domain in the input types', async () => {
    const keyring = new Keyring();
    keyring.unlock(TEST_MNEMONIC);
    const typedData = {
      domain: { name: 'QMS Test', version: '1', chainId: 19480, verifyingContract: '0x0000000000000000000000000000000000000001' },
      types: {
        EIP712Domain: [
          { name: 'name', type: 'string' }, { name: 'version', type: 'string' }, { name: 'chainId', type: 'uint256' }, { name: 'verifyingContract', type: 'address' },
        ],
        Mail: [{ name: 'contents', type: 'string' }],
      },
      primaryType: 'Mail',
      message: { contents: 'Hello QMS' },
    };
    const sig = await keyring.signTypedData(0, typedData);
    const { EIP712Domain: _ignored, ...types } = typedData.types;
    const ok = await verifyTypedData({
      address: deriveAccountInfo(TEST_MNEMONIC, 0).address,
      domain: { ...typedData.domain, verifyingContract: '0x0000000000000000000000000000000000000001' as const },
      types,
      primaryType: 'Mail',
      message: typedData.message,
      signature: sig,
    });
    expect(ok).toBe(true);
    const raw = privateKeyToAccount(derivePrivateKey(TEST_MNEMONIC, 0));
    expect(raw.address).toBe(deriveAccountInfo(TEST_MNEMONIC, 0).address);
  });

  it('verifies public metadata against the seed and detects mismatches', () => {
    const keyring = new Keyring();
    keyring.unlock(TEST_MNEMONIC);
    expect(() => keyring.verifyAccounts([{ index: 0, address: deriveAccountInfo(TEST_MNEMONIC, 0).address }])).not.toThrow();
    expect(() => keyring.verifyAccounts([{ index: 0, address: '0x0000000000000000000000000000000000000001' }])).toThrowError(/does not match/i);
  });

  it('derives a new public account without exposing a key', () => {
    const keyring = new Keyring();
    keyring.unlock(TEST_MNEMONIC);
    const derived = keyring.deriveNewAccount(3);
    expect(derived).toEqual({ index: 3, address: deriveAccountInfo(TEST_MNEMONIC, 3).address });
    expect(Object.keys(derived).sort()).toEqual(['address', 'index']);
  });
});
