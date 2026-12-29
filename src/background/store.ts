import { CHAINS } from '../shared/chains';
import { M3_DEFAULT_BUNDLER } from '../shared/build-env';
import type { SmartAccountRecord, SmartOpRecord, StoredSettings, TxRecord } from '../shared/types';
import type { WalletCollectionV1 } from './wallets';

const KEYS = {
  vault: 'qms.vault.v1',
  wallets: 'qms.wallets.v2',
  settings: 'qms.settings.v1',
  txs: 'qms.txs.v1',
  sites: 'qms.sites.v1',
  lockout: 'qms.lockout.v1',
  smartAccounts: 'qms.smartAccounts.v1',
  smartOps: 'qms.smartOps.v1',
  smartPending: 'qms.smartPending.v1',
} as const;

export interface ConnectedSite {
  origin: string;
  connectedAt: string;
}

export interface LockoutState {
  failedAttempts: number;
  lockedUntil: number;
}

export interface SitePermissions {
  [origin: string]: ConnectedSite;
}

export function defaultSettings(): StoredSettings {
  return { locale: 'zh-CN', autoLockMinutes: 15, selectedChainId: CHAINS[0]?.chainId ?? 19480, privacyMode: false, rpcOverrides: {}, bundlerUrl: M3_DEFAULT_BUNDLER || '' };
}

async function getLocal<T>(key: string, fallback: T): Promise<T> {
  const result = await chrome.storage.local.get(key);
  return (result[key] as T | undefined) ?? fallback;
}

async function setLocal<T>(key: string, value: T): Promise<void> {
  await chrome.storage.local.set({ [key]: value });
}

export const store = {
  keys: KEYS,
  async getVault(): Promise<unknown | null> {
    return (await getLocal<unknown | null>(KEYS.vault, null)) ?? null;
  },
  async setVault(vault: unknown | null): Promise<void> {
    if (vault === null) await chrome.storage.local.remove(KEYS.vault);
    else await setLocal(KEYS.vault, vault);
  },
  async getWallets(): Promise<unknown | null> {
    return (await getLocal<unknown | null>(KEYS.wallets, null)) ?? null;
  },
  async setWallets(collection: WalletCollectionV1): Promise<void> {
    await setLocal(KEYS.wallets, collection);
  },
  async removeLegacyVault(): Promise<void> {
    await chrome.storage.local.remove(KEYS.vault);
  },
  async getSettings(): Promise<StoredSettings> {
    const stored = await getLocal<Partial<StoredSettings>>(KEYS.settings, {});
    const defaults = defaultSettings();
    const merged = { ...defaults, ...stored };
    if (![1, 5, 15, 30, 60].includes(merged.autoLockMinutes)) merged.autoLockMinutes = defaults.autoLockMinutes;
    if (!['zh-CN', 'en-US'].includes(merged.locale)) merged.locale = defaults.locale;
    if (!CHAINS.some((c) => c.chainId === merged.selectedChainId)) merged.selectedChainId = defaults.selectedChainId;
    merged.privacyMode = merged.privacyMode === true;
    merged.rpcOverrides = merged.rpcOverrides && typeof merged.rpcOverrides === 'object' ? { ...merged.rpcOverrides } : {};
    return merged;
  },
  async setSettings(settings: StoredSettings): Promise<void> {
    await setLocal(KEYS.settings, settings);
  },
  async getTxs(): Promise<TxRecord[]> {
    const txs = await getLocal<TxRecord[]>(KEYS.txs, []);
    return Array.isArray(txs) ? txs : [];
  },
  async setTxs(txs: TxRecord[]): Promise<void> {
    // Keep storage bounded; pending/included records are always retained.
    const active = txs.filter((t) => t.status === 'pending' || t.status === 'included');
    const rest = txs.filter((t) => t.status !== 'pending' && t.status !== 'included').slice(0, 300);
    await setLocal(KEYS.txs, [...active, ...rest].slice(0, 400));
  },
  async getSites(): Promise<SitePermissions> {
    const sites = await getLocal<SitePermissions>(KEYS.sites, {});
    return sites && typeof sites === 'object' ? sites : {};
  },
  async setSites(sites: SitePermissions): Promise<void> {
    await setLocal(KEYS.sites, sites);
  },
  async getLockout(): Promise<LockoutState> {
    const l = await getLocal<LockoutState>(KEYS.lockout, { failedAttempts: 0, lockedUntil: 0 });
    return { failedAttempts: Number(l.failedAttempts) || 0, lockedUntil: Number(l.lockedUntil) || 0 };
  },
  async setLockout(lockout: LockoutState): Promise<void> {
    await setLocal(KEYS.lockout, lockout);
  },
  async getSmartAccounts(): Promise<SmartAccountRecord[]> {
    const list = await getLocal<SmartAccountRecord[]>(KEYS.smartAccounts, []);
    return Array.isArray(list) ? list : [];
  },
  async setSmartAccounts(accounts: SmartAccountRecord[]): Promise<void> {
    await setLocal(KEYS.smartAccounts, accounts);
  },
  async getSmartOps(): Promise<SmartOpRecord[]> {
    const list = await getLocal<SmartOpRecord[]>(KEYS.smartOps, []);
    return Array.isArray(list) ? list : [];
  },
  async setSmartOps(ops: SmartOpRecord[]): Promise<void> {
    await setLocal(KEYS.smartOps, ops.slice(0, 100));
  },
  async getSmartPending<T = Record<string, unknown>>(): Promise<Record<string, T>> {
    const map = await getLocal<Record<string, T>>(KEYS.smartPending, {});
    return map && typeof map === 'object' ? map : {};
  },
  async setSmartPending<T = Record<string, unknown>>(map: Record<string, T>): Promise<void> {
    await setLocal(KEYS.smartPending, map);
  },
};
