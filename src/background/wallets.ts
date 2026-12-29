import { AppError } from '../shared/errors';
import type { VaultV1 } from './vault';

export const MAX_WALLETS = 10;

export interface WalletEntry {
  id: string;
  name: string;
  createdAt: string;
  vault: VaultV1;
}

export interface WalletCollectionV1 {
  version: 1;
  activeWalletId: string;
  wallets: WalletEntry[];
}

function isVaultLike(value: unknown): value is VaultV1 {
  if (!value || typeof value !== 'object') return false;
  const vault = value as Partial<VaultV1>;
  return typeof vault.vaultId === 'string'
    && typeof vault.kdf === 'object'
    && vault.kdf !== null
    && typeof vault.cipher === 'object'
    && vault.cipher !== null
    && typeof vault.publicMeta === 'object'
    && vault.publicMeta !== null
    && Array.isArray(vault.publicMeta.accounts);
}

/** Wrap the legacy single-vault record as the first entry of the multi-wallet collection. */
export function migrateLegacyVault(vault: VaultV1): WalletCollectionV1 {
  if (!isVaultLike(vault)) throw new AppError('VAULT_CORRUPT', 'Vault data is corrupted');
  return {
    version: 1,
    activeWalletId: vault.vaultId,
    wallets: [{ id: vault.vaultId, name: 'Wallet 1', createdAt: vault.createdAt, vault }],
  };
}

export function parseWalletCollection(raw: unknown): WalletCollectionV1 | null {
  if (raw === null || raw === undefined) return null;
  if (!raw || typeof raw !== 'object') throw new AppError('VAULT_CORRUPT', 'Wallet collection is corrupted');
  const candidate = raw as Partial<WalletCollectionV1>;
  if (candidate.version !== 1 || !Array.isArray(candidate.wallets) || typeof candidate.activeWalletId !== 'string') {
    throw new AppError('VAULT_CORRUPT', 'Wallet collection is corrupted');
  }
  if (candidate.wallets.length === 0 || candidate.wallets.length > MAX_WALLETS) {
    throw new AppError('VAULT_CORRUPT', 'Wallet collection is corrupted');
  }
  const ids = new Set<string>();
  for (const wallet of candidate.wallets) {
    if (
      !wallet
      || typeof wallet.id !== 'string'
      || !wallet.id
      || typeof wallet.name !== 'string'
      || !wallet.name.trim()
      || typeof wallet.createdAt !== 'string'
      || !isVaultLike(wallet.vault)
      || wallet.vault.vaultId !== wallet.id
      || ids.has(wallet.id)
    ) {
      throw new AppError('VAULT_CORRUPT', 'Wallet collection is corrupted');
    }
    ids.add(wallet.id);
  }
  if (!ids.has(candidate.activeWalletId)) throw new AppError('VAULT_CORRUPT', 'Wallet collection is corrupted');
  return candidate as WalletCollectionV1;
}

export function activeWallet(collection: WalletCollectionV1): WalletEntry {
  const wallet = collection.wallets.find((entry) => entry.id === collection.activeWalletId);
  if (!wallet) throw new AppError('VAULT_CORRUPT', 'Active wallet is missing');
  return wallet;
}

export function walletById(collection: WalletCollectionV1, walletId: string): WalletEntry | undefined {
  return collection.wallets.find((entry) => entry.id === walletId);
}

export function nextDefaultWalletName(collection: WalletCollectionV1): string {
  const names = new Set(collection.wallets.map((wallet) => wallet.name.trim().toLowerCase()));
  let index = collection.wallets.length + 1;
  while (names.has(`wallet ${index}`)) index += 1;
  return `Wallet ${index}`;
}

/** Produce a readable, unique name from optional user input. Control characters are stripped. */
export function uniqueWalletName(collection: WalletCollectionV1, requested: string | undefined): string {
  const clean = (requested ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 32);
  const names = new Set(collection.wallets.map((wallet) => wallet.name.trim().toLowerCase()));
  let base = clean || nextDefaultWalletName(collection);
  if (!names.has(base.toLowerCase())) return base;
  let suffix = 2;
  while (names.has(`${base} ${suffix}`.toLowerCase())) suffix += 1;
  base = base.slice(0, 30).trimEnd();
  return `${base} ${suffix}`;
}
