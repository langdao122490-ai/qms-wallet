import { describe, expect, it } from 'vitest';
import type { VaultV1 } from '../../src/background/vault';
import {
  activeWallet,
  MAX_WALLETS,
  migrateLegacyVault,
  nextDefaultWalletName,
  parseWalletCollection,
  uniqueWalletName,
  type WalletCollectionV1,
} from '../../src/background/wallets';

function makeVault(id: string, backupConfirmed = true): VaultV1 {
  return {
    version: 1,
    vaultId: id,
    kdf: { name: 'pbkdf2-sha256', iterations: 600_000, salt: 'c2FsdA==' },
    cipher: { name: 'aes-256-gcm', iv: 'aXY=', ciphertext: 'Y2lwaGVy' },
    publicMeta: {
      accounts: [{ index: 0, address: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266', name: 'Account 1' }],
      selectedIndex: 0,
      backupConfirmed,
    },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

describe('multi-wallet collection', () => {
  it('migrates the legacy single vault as Wallet 1 without changing its ciphertext', () => {
    const legacy = makeVault('legacy-vault', false);
    const collection = migrateLegacyVault(legacy);
    expect(collection.version).toBe(1);
    expect(collection.activeWalletId).toBe('legacy-vault');
    expect(collection.wallets).toHaveLength(1);
    expect(collection.wallets[0]).toMatchObject({ id: 'legacy-vault', name: 'Wallet 1' });
    expect(collection.wallets[0]?.vault).toBe(legacy);
    expect(parseWalletCollection(collection)?.wallets[0]?.vault.publicMeta.backupConfirmed).toBe(false);
  });

  it('stores independent encrypted vaults under distinct ids and selects the active one', () => {
    const collection = migrateLegacyVault(makeVault('wallet-a'));
    const second = makeVault('wallet-b');
    collection.wallets.push({ id: second.vaultId, name: 'Test wallet B', createdAt: second.createdAt, vault: second });
    collection.activeWalletId = second.vaultId;
    const parsed = parseWalletCollection(collection);
    expect(parsed?.wallets.map((wallet) => wallet.id)).toEqual(['wallet-a', 'wallet-b']);
    expect(parsed && activeWallet(parsed).name).toBe('Test wallet B');
    expect(parsed?.wallets[0]?.vault).not.toBe(parsed?.wallets[1]?.vault);
  });

  it('rejects malformed collections, duplicate ids, mismatched vault ids and missing active wallet', () => {
    const base = migrateLegacyVault(makeVault('wallet-a'));
    expect(() => parseWalletCollection({ ...base, version: 2 })).toThrowError(/corrupted/i);
    expect(() => parseWalletCollection({ ...base, activeWalletId: 'missing' })).toThrowError(/corrupted/i);
    expect(() => parseWalletCollection({ ...base, wallets: [] })).toThrowError(/corrupted/i);
    expect(() => parseWalletCollection({ ...base, wallets: [base.wallets[0], base.wallets[0]] })).toThrowError(/corrupted/i);
    const wrongVault = makeVault('other-vault');
    expect(() => parseWalletCollection({ ...base, wallets: [{ ...base.wallets[0], id: 'wrong-id', vault: wrongVault }] })).toThrowError(/corrupted/i);
    expect(parseWalletCollection(null)).toBeNull();
  });

  it('generates unique readable names and caps the wallet count', () => {
    const collection = migrateLegacyVault(makeVault('wallet-a'));
    expect(nextDefaultWalletName(collection)).toBe('Wallet 2');
    expect(uniqueWalletName(collection, undefined)).toBe('Wallet 2');
    expect(uniqueWalletName(collection, '  Test wallet\tB  ')).toBe('Test wallet B');
    expect(uniqueWalletName(collection, 'Wallet 1')).toBe('Wallet 1 2');
    const named: WalletCollectionV1 = {
      ...collection,
      wallets: [...collection.wallets, { id: 'wallet-b', name: 'Test wallet B', createdAt: '2026-01-01T00:00:00.000Z', vault: makeVault('wallet-b') }],
    };
    expect(uniqueWalletName(named, 'Test wallet B')).toBe('Test wallet B 2');
    expect(MAX_WALLETS).toBe(10);
  });
});
