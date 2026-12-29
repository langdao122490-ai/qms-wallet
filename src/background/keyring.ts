import { generateMnemonic, mnemonicToSeedSync, validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { HDKey } from '@scure/bip32';
import { bytesToHex } from 'viem';
import { privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';
import type { Hex } from '../shared/types';
import { AppError } from '../shared/errors';

export const DERIVATION_PATH_PREFIX = "m/44'/60'/0'/0";
export const MAX_ACCOUNTS = 20;

export function normalizeMnemonic(input: string): string {
  return input.trim().toLowerCase().split(/\s+/).filter(Boolean).join(' ');
}

export function generateMnemonicPhrase(wordCount: 12 | 24): string {
  return generateMnemonic(wordlist, wordCount === 24 ? 256 : 128);
}

export function isValidMnemonic(input: string): boolean {
  return validateMnemonic(normalizeMnemonic(input), wordlist);
}

export function derivePrivateKey(mnemonic: string, index: number): Hex {
  if (!Number.isInteger(index) || index < 0 || index > 0x7fffffff) throw new AppError('INVALID_ACCOUNT_INDEX', 'Invalid account index');
  const seed = mnemonicToSeedSync(normalizeMnemonic(mnemonic));
  const root = HDKey.fromMasterSeed(seed);
  const child = root.derive(`${DERIVATION_PATH_PREFIX}/${index}`);
  if (!child.privateKey) throw new AppError('DERIVATION_FAILED', 'Could not derive account key');
  return bytesToHex(child.privateKey);
}

export interface DerivedAccountInfo {
  index: number;
  address: `0x${string}`;
}

export function deriveAccountInfo(mnemonic: string, index: number): DerivedAccountInfo {
  const account = privateKeyToAccount(derivePrivateKey(mnemonic, index));
  return { index, address: account.address };
}

/**
 * Holds the decrypted mnemonic and derived signing accounts in background memory only.
 * `lock()` drops all references; popup/content never receive these objects.
 */
export class Keyring {
  private mnemonic: string | null = null;
  private accounts = new Map<number, PrivateKeyAccount>();

  get isUnlocked(): boolean {
    return this.mnemonic !== null;
  }

  unlock(mnemonic: string): void {
    const normalized = normalizeMnemonic(mnemonic);
    if (!isValidMnemonic(normalized)) throw new AppError('INVALID_MNEMONIC', 'Mnemonic checksum or words are invalid');
    this.mnemonic = normalized;
    this.accounts.clear();
  }

  lock(): void {
    this.mnemonic = null;
    this.accounts.clear();
  }

  word(index: number): string {
    if (!this.mnemonic) throw new AppError('LOCKED', 'Wallet is locked');
    const words = this.mnemonic.split(' ');
    const w = words[index];
    if (!w) throw new AppError('INVALID_WORD_INDEX', 'Invalid word index');
    return w;
  }

  wordCount(): number {
    if (!this.mnemonic) throw new AppError('LOCKED', 'Wallet is locked');
    return this.mnemonic.split(' ').length;
  }

  private account(index: number): PrivateKeyAccount {
    if (!this.mnemonic) throw new AppError('LOCKED', 'Wallet is locked');
    let account = this.accounts.get(index);
    if (!account) {
      account = privateKeyToAccount(derivePrivateKey(this.mnemonic, index));
      this.accounts.set(index, account);
    }
    return account;
  }

  /** Derive the public address for a new account without returning any key material. */
  deriveNewAccount(index: number): DerivedAccountInfo {
    const account = this.account(index);
    return { index, address: account.address };
  }

  /** Re-derive and verify that public account metadata matches the unlocked seed. */
  verifyAccounts(accounts: Array<{ index: number; address: string }>): void {
    for (const meta of accounts) {
      const derived = this.account(meta.index);
      if (derived.address.toLowerCase() !== meta.address.toLowerCase()) {
        throw new AppError('VAULT_CORRUPT', 'Stored account metadata does not match the seed');
      }
    }
  }

  async signTransaction(index: number, transaction: Record<string, unknown>): Promise<Hex> {
    const account = this.account(index);
    // Defense in depth: only EIP-1559 (type 2) and EIP-7702 (type 4) are signed. QMS rejects type-3
    // blob transactions, so the keyring must refuse to serialize one even if a caller asks for it.
    if (transaction.type !== 'eip1559' && transaction.type !== 'eip7702') {
      throw new AppError('UNSUPPORTED_TX_TYPE', 'Only EIP-1559 (type 2) and EIP-7702 (type 4) transactions are signed');
    }
    // viem's signTransaction overloads are strict; the transaction shape is validated by the caller.
    return account.signTransaction(transaction as Parameters<PrivateKeyAccount['signTransaction']>[0]);
  }

  /** Sign a raw 32-byte digest (used for ERC-4337 userOpHash) and return a 65-byte r||s||v signature. */
  async signHash(index: number, hash: Hex): Promise<Hex> {
    return this.account(index).sign({ hash });
  }

  /** Sign an EIP-7702 authorization tuple for the given account (M3 upgrade flow). */
  async signAuthorization(index: number, authorization: { chainId: number; contractAddress: Hex; nonce: number }) {
    return this.account(index).signAuthorization(authorization);
  }

  async signMessage(index: number, messageHex: Hex): Promise<Hex> {
    const account = this.account(index);
    return account.signMessage({ message: { raw: messageHex } });
  }

  async signTypedData(index: number, typedDataInput: unknown): Promise<Hex> {
    const account = this.account(index);
    if (!typedDataInput || typeof typedDataInput !== 'object') throw new AppError('INVALID_TYPED_DATA', 'Typed data must be an object');
    const input = typedDataInput as {
      domain?: Record<string, unknown>;
      types?: Record<string, Array<{ name: string; type: string }>>;
      primaryType?: string;
      message?: Record<string, unknown>;
    };
    if (!input.domain || !input.types || !input.primaryType || !input.message) {
      throw new AppError('INVALID_TYPED_DATA', 'Typed data is missing domain, types, primaryType or message');
    }
    const { EIP712Domain: _domainType, ...types } = input.types;
    if (!types[input.primaryType]) throw new AppError('INVALID_TYPED_DATA', 'primaryType is not defined in types');
    return account.signTypedData({
      domain: input.domain,
      types,
      primaryType: input.primaryType,
      message: input.message,
    } as unknown as Parameters<PrivateKeyAccount['signTypedData']>[0]);
  }
}
