import { getAddress, isAddress, type Hex } from 'viem';
import { CHAINS, getChain, toPublicChain } from '../shared/chains';
import { AppError, errorToJSON, PROVIDER_ERRORS, ProviderError } from '../shared/errors';
import { formatAssetAmount, hexToUtf8OrHex, safeJsonStringify } from '../shared/format';
import { buildEthAccountsPermission, parseWalletRequestPermissions } from '../shared/permissions';
import { checkPhishing } from '../shared/phishing';
import { validateRpcUrl } from '../shared/rpc-url';
import {
  ALLOWED_PROVIDER_METHODS,
  EVENT_CHANNEL,
  isUiEnvelope,
  PROVIDER_PORT_NAME,
  READ_ONLY_PROVIDER_METHODS,
  UI_CHANNEL,
  type ProviderPortOutbound,
  type ProviderPortRequest,
  type UiRequest,
  type UiRequestMap,
  type UiRequestType,
} from '../shared/protocol';
import type {
  AccountMeta,
  BackupSessionView,
  ChainConfig,
  DappRequestKind,
  DappRequestView,
  PhishingResult,
  PreparedTx,
  StoredSettings,
  TxRecord,
  WalletState,
  WarningItem,
} from '../shared/types';
import { getActivity } from './history';
import { deriveAccountInfo, generateMnemonicPhrase, isValidMnemonic, Keyring, MAX_ACCOUNTS, normalizeMnemonic } from './keyring';
import { hexToBigInt, JsonRpcError, rpc, toQuantity } from './rpc';
import { store } from './store';
import { prepareReplacement, prepareTransaction, refreshTransactions, replaceTransaction, signAndBroadcast } from './tx-service';
import {
  completePasskeyRegistration, getSmartState, preparePasskeyRegistration, preparePasskeyUserOp, sendEcdsaUserOp, submitPasskeyUserOp, upgradeCurrentEoa,
} from './smart-account';
import { QMS_M3 } from '../shared/m3';
import { assertPasswordPolicy, decryptVault, encryptVault, type VaultV1 } from './vault';
import {
  activeWallet,
  MAX_WALLETS,
  migrateLegacyVault,
  parseWalletCollection,
  uniqueWalletName,
  walletById,
  type WalletCollectionV1,
} from './wallets';

const AUTO_LOCK_ALARM = 'qms-auto-lock';
const TX_POLL_ALARM = 'qms-tx-poll';
const APPROVAL_TTL_MS = 10 * 60 * 1000;
const BACKUP_TTL_MS = 30 * 60 * 1000;
const REVEAL_TTL_MS = 60 * 1000;

const keyring = new Keyring();
const unlockedMnemonics = new Map<string, string>();
let backupSession: { id: string; challengeIndices: number[]; revealed: Set<number>; expiresAt: number; wordCount: number } | null = null;
const revealSessions = new Map<string, { expiresAt: number }>();

interface PendingRecord {
  view: DappRequestView;
  port: chrome.runtime.Port | null;
  /** The id of the original provider request; responses must use this, not the approval-request id. */
  providerRequestId: string;
  windowId: number | null;
  txParams?: { to: string; valueWei: string; data: Hex };
}

interface ProviderPortState {
  origin: string;
  pendingId: string | null;
}

interface DeferredConnect {
  id: string;
  port: chrome.runtime.Port;
  providerRequestId: string;
  state: ProviderPortState;
  origin: string;
  method: 'eth_requestAccounts' | 'wallet_requestPermissions';
  params: unknown;
  expiresAt: number;
  windowId: number | null;
  timer: ReturnType<typeof setTimeout>;
}

const pendingRequests = new Map<string, PendingRecord>();
const approvalWindows = new Map<number, string>();
const deferredConnects = new Map<string, DeferredConnect>();
const deferredConnectWindows = new Map<number, string>();
const providerPorts = new Map<chrome.runtime.Port, ProviderPortState>();
let quickPollTimer: ReturnType<typeof setTimeout> | null = null;

function randomHex(bytes = 16): string {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return [...arr].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function touchActivitySoon(): void {
  void (async () => {
    try {
      const settings = await store.getSettings();
      await chrome.alarms.create(AUTO_LOCK_ALARM, { delayInMinutes: settings.autoLockMinutes });
    } catch {
      /* alarm failures must not break wallet actions */
    }
  })();
}

async function notifyState(): Promise<void> {
  try {
    await chrome.runtime.sendMessage({ channel: EVENT_CHANNEL, event: 'state' });
  } catch {
    /* no open popup/approval page */
  }
}

async function notifyPending(id: string): Promise<void> {
  try {
    await chrome.runtime.sendMessage({ channel: EVENT_CHANNEL, event: 'pending', pendingId: id });
  } catch {
    /* no listener */
  }
}

async function loadWalletCollection(): Promise<WalletCollectionV1 | null> {
  const stored = parseWalletCollection(await store.getWallets());
  if (stored) return stored;
  // One-time migration for profiles that still use the original single-vault record.
  const legacy = await store.getVault();
  if (!legacy) return null;
  const collection = migrateLegacyVault(legacy as VaultV1);
  await store.setWallets(collection);
  await store.removeLegacyVault();
  return collection;
}

async function loadVault(): Promise<VaultV1 | null> {
  const collection = await loadWalletCollection();
  return collection ? activeWallet(collection).vault : null;
}

function selectedVaultAddress(vault: VaultV1 | null): string | null {
  if (!vault) return null;
  const accounts = vault.publicMeta.accounts;
  const selectedIndex = Math.min(Math.max(vault.publicMeta.selectedIndex, 0), Math.max(accounts.length - 1, 0));
  return accounts[selectedIndex]?.address ?? null;
}

async function saveVault(vault: VaultV1): Promise<void> {
  const collection = await loadWalletCollection();
  if (!collection) throw new AppError('VAULT_CORRUPT', 'Wallet collection is missing');
  const entry = walletById(collection, collection.activeWalletId);
  if (!entry) throw new AppError('VAULT_CORRUPT', 'Active wallet is missing');
  vault.updatedAt = new Date().toISOString();
  entry.vault = vault;
  await store.setWallets(collection);
}

function settingsView(settings: StoredSettings): WalletState['settings'] {
  return {
    locale: settings.locale,
    autoLockMinutes: settings.autoLockMinutes,
    selectedChainId: settings.selectedChainId,
    etherscanApiKeySet: !!settings.etherscanApiKey,
    privacyMode: settings.privacyMode === true,
    rpcOverrides: { ...(settings.rpcOverrides ?? {}) },
    bundlerUrl: settings.bundlerUrl?.trim() ?? '',
  };
}

/** M3 smart accounts always use QMS Testnet (with any user custom RPC) and the configured bundler. */
function smartDeps(settings: StoredSettings, collection: WalletCollectionV1): { rpcUrl: string; bundlerUrl: string; walletId: string; primaryWalletId: string } {
  const chain = resolveChain(getChain(QMS_M3.chainId), settings);
  return {
    rpcUrl: chain.rpc[0] as string,
    bundlerUrl: (settings.bundlerUrl ?? '').trim(),
    walletId: collection.activeWalletId,
    primaryWalletId: collection.wallets[0]?.id ?? collection.activeWalletId,
  };
}

async function verifyBundlerUrl(url: string): Promise<string> {
  const check = validateRpcUrl(url);
  if (!check.ok || !check.normalizedUrl) throw new AppError(check.error ?? 'RPC_URL_INVALID', 'Invalid bundler URL');
  let body: { result?: string; error?: { message?: string } };
  try {
    const res = await fetch(check.normalizedUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }), signal: AbortSignal.timeout(8000) });
    body = (await res.json()) as typeof body;
  } catch {
    throw new AppError('BUNDLER_UNREACHABLE', 'Could not reach the bundler endpoint');
  }
  if (body.error) throw new AppError('BUNDLER_UNREACHABLE', 'Bundler returned an error to eth_chainId');
  if (hexToBigInt(body.result) !== BigInt(QMS_M3.chainId)) throw new AppError('BUNDLER_CHAIN_MISMATCH', 'Bundler is not serving QMS Testnet (19480)');
  return check.normalizedUrl;
}

/** Apply the user's per-chain custom RPC override for this operation only; chain metadata stays built-in. */
function resolveChain(chain: ChainConfig, settings: StoredSettings): ChainConfig {
  const custom = settings.rpcOverrides?.[String(chain.chainId)];
  if (!custom || custom === chain.rpc[0]) return chain;
  return { ...chain, rpc: [custom, ...chain.rpc.slice(1)] };
}

function ensureBackupSession(): NonNullable<typeof backupSession> {
  if (backupSession && backupSession.expiresAt > Date.now()) return backupSession;
  const wordCount = keyring.wordCount();
  const indices = new Set<number>();
  while (indices.size < 3) {
    const arr = new Uint32Array(1);
    crypto.getRandomValues(arr);
    indices.add((arr[0] as number) % wordCount);
  }
  backupSession = {
    id: randomHex(16),
    challengeIndices: [...indices].sort((a, b) => a - b),
    revealed: new Set<number>(),
    expiresAt: Date.now() + BACKUP_TTL_MS,
    wordCount,
  };
  return backupSession;
}

function backupSessionView(): BackupSessionView | null {
  if (!backupSession || backupSession.expiresAt <= Date.now()) return null;
  return {
    id: backupSession.id,
    wordCount: backupSession.wordCount,
    challengeIndices: [...backupSession.challengeIndices],
    revealedIndices: [...backupSession.revealed],
    expiresAt: backupSession.expiresAt,
  };
}

async function getWalletState(): Promise<WalletState> {
  const [collection, settings] = await Promise.all([loadWalletCollection(), store.getSettings()]);
  const vault = collection ? activeWallet(collection).vault : null;
  const base: WalletState = {
    initialized: !!vault,
    locked: !(vault && keyring.isUnlocked),
    backupConfirmed: vault?.publicMeta.backupConfirmed ?? false,
    backupSession: null,
    activeWalletId: collection?.activeWalletId ?? null,
    wallets: collection ? collection.wallets.map((entry) => {
      const entries = entry.vault.publicMeta.accounts;
      const idx = Math.min(Math.max(entry.vault.publicMeta.selectedIndex, 0), Math.max(entries.length - 1, 0));
      return {
        id: entry.id,
        name: entry.name,
        address: entries[idx]?.address ?? null,
        active: entry.id === collection.activeWalletId,
        backupConfirmed: entry.vault.publicMeta.backupConfirmed,
      };
    }) : [],
    accounts: [],
    selectedIndex: 0,
    selectedAddress: null,
    chains: CHAINS.map((c) => toPublicChain(resolveChain(c, settings))),
    selectedChainId: settings.selectedChainId,
    settings: settingsView(settings),
  };
  if (!vault) return base;
  const accounts = vault.publicMeta.accounts;
  const selectedIndex = Math.min(Math.max(vault.publicMeta.selectedIndex, 0), Math.max(accounts.length - 1, 0));
  base.accounts = accounts;
  base.selectedIndex = selectedIndex;
  base.selectedAddress = accounts[selectedIndex]?.address ?? null;
  if (keyring.isUnlocked && !vault.publicMeta.backupConfirmed) base.backupSession = backupSessionView() ?? (() => {
    ensureBackupSession();
    return backupSessionView();
  })();
  return base;
}

async function requireUnlocked(): Promise<{ vault: VaultV1; settings: StoredSettings; account: AccountMeta; accountIndex: number; collection: WalletCollectionV1; walletId: string }> {
  const collection = await loadWalletCollection();
  if (!collection) throw new AppError('NOT_INITIALIZED', 'Wallet is not initialized');
  if (!keyring.isUnlocked) throw new AppError('LOCKED', 'Wallet is locked');
  const wallet = activeWallet(collection);
  const vault = wallet.vault;
  const settings = await store.getSettings();
  const index = Math.min(Math.max(vault.publicMeta.selectedIndex, 0), vault.publicMeta.accounts.length - 1);
  const account = vault.publicMeta.accounts[index];
  if (!account) throw new AppError('VAULT_CORRUPT', 'No account configured');
  return { vault, settings, account, accountIndex: index, collection, walletId: wallet.id };
}

async function checkBackoff(): Promise<void> {
  const lockout = await store.getLockout();
  const now = Date.now();
  if (lockout.lockedUntil > now) {
    throw new AppError('LOCKED_OUT', `Too many attempts. Try again in ${Math.ceil((lockout.lockedUntil - now) / 1000)}s`, {
      retryAfterMs: lockout.lockedUntil - now,
    });
  }
}

async function recordPasswordFailure(): Promise<number> {
  const lockout = await store.getLockout();
  lockout.failedAttempts += 1;
  const delay = lockout.failedAttempts >= 5 ? Math.min(300_000, 5_000 * 2 ** (lockout.failedAttempts - 5)) : 0;
  lockout.lockedUntil = Date.now() + delay;
  await store.setLockout(lockout);
  return delay;
}

async function resetPasswordFailures(): Promise<void> {
  await store.setLockout({ failedAttempts: 0, lockedUntil: 0 });
}

async function verifyPasswordForReveal(password: string): Promise<VaultV1> {
  const vault = await loadVault();
  if (!vault) throw new AppError('NOT_INITIALIZED', 'Wallet is not initialized');
  await checkBackoff();
  try {
    await decryptVault(vault, password);
  } catch (error) {
    if (error instanceof AppError && (error.code === 'VAULT_DECRYPT_FAILED' || error.code === 'INVALID_PASSWORD')) {
      const delay = await recordPasswordFailure();
      throw new AppError('INVALID_PASSWORD', delay > 0 ? `Invalid password. Try again in ${Math.ceil(delay / 1000)}s` : 'Invalid password');
    }
    throw error;
  }
  await resetPasswordFailures();
  return vault;
}

function broadcastEvent(event: 'accountsChanged' | 'chainChanged' | 'connect' | 'disconnect' | 'message', data: unknown): void {
  for (const port of providerPorts.keys()) {
    try {
      port.postMessage({ type: 'event', event, data } satisfies ProviderPortOutbound);
    } catch {
      /* disconnected port */
    }
  }
}

async function broadcastAccounts(): Promise<void> {
  const [sites, vault, settings] = await Promise.all([store.getSites(), loadVault(), store.getSettings()]);
  void settings;
  const address = vault && keyring.isUnlocked ? vault.publicMeta.accounts[vault.publicMeta.selectedIndex]?.address ?? null : null;
  for (const [port, state] of providerPorts) {
    try {
      port.postMessage({
        type: 'event',
        event: 'accountsChanged',
        data: address && sites[state.origin] ? [address] : [],
      } satisfies ProviderPortOutbound);
    } catch {
      /* ignore */
    }
  }
}

async function broadcastChain(): Promise<void> {
  const settings = await store.getSettings();
  broadcastEvent('chainChanged', toQuantity(settings.selectedChainId));
}

function closeApprovalWindow(windowId: number | null): void {
  if (windowId === null) return;
  approvalWindows.delete(windowId);
  // Let the approval button's click and the dapp.resolve response settle before Chrome
  // tears down the window. Closing synchronously can interrupt the click itself.
  setTimeout(() => {
    try {
      void chrome.windows.remove(windowId).catch(() => undefined);
    } catch {
      /* window may already be closed */
    }
  }, 180);
}

function toProviderError(error: unknown): ProviderError {
  if (error instanceof ProviderError) return error;
  if (error instanceof JsonRpcError) {
    const code = Number.isInteger(error.code) && error.code <= 0 ? error.code : -32603;
    return new ProviderError(code, error.message, error.data);
  }
  if (error instanceof AppError) {
    if (error.code === 'LOCKED') return new ProviderError(4100, 'QMS Wallet is locked.');
    if (error.code === 'PHISHING_ACK_REQUIRED') return new ProviderError(4001, 'User did not acknowledge the phishing warning.');
    if (['ESTIMATION_FAILED', 'INSUFFICIENT_FUNDS', 'INVALID_AMOUNT', 'INVALID_ADDRESS', 'INVALID_DATA'].includes(error.code)) {
      return new ProviderError(-32000, error.message, error.data);
    }
    if (error.code === 'UNSUPPORTED_CHAIN') return new ProviderError(4902, error.message);
    return new ProviderError(-32603, error.message, error.data);
  }
  return new ProviderError(-32603, error instanceof Error ? error.message : 'Internal error');
}

function postProviderResponse(port: chrome.runtime.Port | null, id: string, result: unknown): void {
  if (!port) return;
  try {
    port.postMessage({ type: 'response', id, result } satisfies ProviderPortOutbound);
  } catch {
    /* port disconnected */
  }
}

function postProviderError(port: chrome.runtime.Port | null, id: string, error: unknown): void {
  if (!port) return;
  const e = toProviderError(error);
  try {
    port.postMessage({ type: 'response', id, error: { code: e.code, message: e.message, ...(e.data !== undefined ? { data: e.data } : {}) } } satisfies ProviderPortOutbound);
  } catch {
    /* port disconnected */
  }
}

function permissionFor(origin: string, address: string) {
  return buildEthAccountsPermission({ origin, address, id: randomHex(16) });
}

function connectRequestResult(method: string, origin: string, address: string): unknown {
  return method === 'wallet_requestPermissions' ? [permissionFor(origin, address)] : [address];
}

function takeDeferred(id: string): DeferredConnect | null {
  const record = deferredConnects.get(id);
  if (!record) return null;
  deferredConnects.delete(id);
  clearTimeout(record.timer);
  if (record.windowId !== null) deferredConnectWindows.delete(record.windowId);
  if (record.state.pendingId === id) record.state.pendingId = null;
  return record;
}

function rejectDeferred(id: string, error: unknown): void {
  const record = takeDeferred(id);
  if (!record) return;
  postProviderError(record.port, record.providerRequestId, error);
}

/**
 * Keep a connect request pending while the wallet is locked or not initialized yet.
 * The extension popup handles unlock/onboarding; completing it resumes this request.
 */
async function deferConnect(params: {
  port: chrome.runtime.Port;
  state: ProviderPortState;
  requestId: string;
  method: DeferredConnect['method'];
  params: unknown;
  origin: string;
}): Promise<void> {
  const id = randomHex(16);
  params.state.pendingId = id;
  const record: DeferredConnect = {
    id,
    port: params.port,
    providerRequestId: params.requestId,
    state: params.state,
    origin: params.origin,
    method: params.method,
    params: params.params,
    expiresAt: Date.now() + APPROVAL_TTL_MS,
    windowId: null,
    timer: setTimeout(() => {
      rejectDeferred(id, new ProviderError(4001, 'Connection request expired.'));
    }, APPROVAL_TTL_MS),
  };
  deferredConnects.set(id, record);
  try {
    const win = await chrome.windows.create({
      url: chrome.runtime.getURL('popup.html'),
      type: 'popup',
      width: 388,
      height: 700,
      focused: true,
    });
    if (!deferredConnects.has(id)) {
      if (win?.id !== undefined) void chrome.windows.remove(win.id).catch(() => undefined);
      return;
    }
    if (!win || win.id === undefined) throw new Error('chrome.windows.create returned no window');
    record.windowId = win.id;
    deferredConnectWindows.set(win.id, id);
  } catch (error) {
    if (deferredConnects.has(id)) {
      rejectDeferred(id, new AppError('APPROVAL_WINDOW_FAILED', error instanceof Error ? error.message : 'Could not open wallet window'));
    }
  }
}

/** Resume deferred connect requests once the wallet becomes unlocked (after onboarding or unlock). */
async function resumeDeferredConnects(): Promise<void> {
  if (deferredConnects.size === 0) return;
  const collection = await loadWalletCollection();
  if (!collection || !keyring.isUnlocked) return;
  for (const [id, snapshot] of [...deferredConnects]) {
    if (!deferredConnects.has(id)) continue;
    if (snapshot.expiresAt <= Date.now()) {
      rejectDeferred(id, new ProviderError(4001, 'Connection request expired.'));
      continue;
    }
    const record = takeDeferred(id);
    if (!record) continue;
    try {
      const { account } = await requireUnlocked();
      const sites = await store.getSites();
      if (sites[record.origin]) {
        postProviderResponse(record.port, record.providerRequestId, connectRequestResult(record.method, record.origin, account.address));
        continue;
      }
      const settings = await store.getSettings();
      const chain = resolveChain(getChain(settings.selectedChainId), settings);
      await openConnectApproval({
        port: record.port,
        portState: record.state,
        requestId: record.providerRequestId,
        method: record.method,
        params: record.params,
        origin: record.origin,
        accountAddress: account.address,
        chain,
      });
    } catch (error) {
      if (record.state.pendingId && !pendingRequests.has(record.state.pendingId)) record.state.pendingId = null;
      postProviderError(record.port, record.providerRequestId, error);
    }
  }
}

function rejectAllPending(error: ProviderError): void {
  for (const [approvalId, record] of [...pendingRequests.entries()]) {
    postProviderError(record.port, record.providerRequestId, error);
    const portState = record.port ? providerPorts.get(record.port) : undefined;
    if (portState?.pendingId === approvalId) portState.pendingId = null;
    pendingRequests.delete(approvalId);
    closeApprovalWindow(record.windowId);
  }
}

async function lockWallet(): Promise<void> {
  keyring.lock();
  unlockedMnemonics.clear();
  backupSession = null;
  revealSessions.clear();
  rejectAllPending(new ProviderError(4100, 'QMS Wallet is locked.'));
  await broadcastAccounts();
  await notifyState();
}

async function openApproval(params: {
  port: chrome.runtime.Port;
  portState: ProviderPortState;
  requestId: string;
  kind: DappRequestKind;
  method: string;
  params: unknown;
  chain: ChainConfig;
  summary: string;
  warnings?: WarningItem[];
  preparedTx?: PreparedTx;
  view?: Partial<DappRequestView>;
  txParams?: PendingRecord['txParams'];
}): Promise<void> {
  if (params.portState.pendingId) throw PROVIDER_ERRORS.requestPending();
  const phishing: PhishingResult = checkPhishing(params.portState.origin);
  const id = randomHex(16);
  const view: DappRequestView = {
    id,
    origin: phishing.origin,
    host: phishing.host,
    phishing,
    chainId: params.chain.chainId,
    chainName: params.chain.name,
    kind: params.kind,
    method: params.method,
    params: params.params,
    summary: params.summary,
    warnings: params.warnings ?? [],
    ...(params.preparedTx ? { preparedTx: params.preparedTx } : {}),
    createdAt: new Date().toISOString(),
    expiresAt: Date.now() + APPROVAL_TTL_MS,
    ...(params.view ?? {}),
  };
  const record: PendingRecord = { view, port: params.port, providerRequestId: params.requestId, windowId: null, ...(params.txParams ? { txParams: params.txParams } : {}) };
  pendingRequests.set(id, record);
  params.portState.pendingId = id;
  try {
    const win = await chrome.windows.create({
      url: chrome.runtime.getURL(`approval.html?id=${encodeURIComponent(id)}`),
      type: 'popup',
      width: 430,
      height: 760,
      focused: true,
    });
    if (!win) throw new Error('chrome.windows.create returned no window');
    if (!pendingRequests.has(id)) {
      // The request was resolved before the window finished opening.
      if (win.id !== undefined) void chrome.windows.remove(win.id).catch(() => undefined);
      return;
    }
    record.windowId = win.id ?? null;
    if (win.id !== undefined) approvalWindows.set(win.id, id);
    void notifyPending(id);
  } catch (error) {
    pendingRequests.delete(id);
    params.portState.pendingId = null;
    throw new AppError('APPROVAL_WINDOW_FAILED', error instanceof Error ? error.message : 'Could not open approval window');
  }
}

async function openConnectApproval(params: {
  port: chrome.runtime.Port;
  portState: ProviderPortState;
  requestId: string;
  method: 'eth_requestAccounts' | 'wallet_requestPermissions';
  params: unknown;
  origin: string;
  accountAddress: string;
  chain: ChainConfig;
}): Promise<void> {
  await openApproval({
    port: params.port,
    portState: params.portState,
    requestId: params.requestId,
    kind: 'connect',
    method: params.method,
    params: params.params,
    chain: params.chain,
    summary: `Connect to ${checkPhishing(params.origin).displayHost}`,
    view: {
      params: {
        requestedAccount: params.accountAddress,
        ...(params.method === 'wallet_requestPermissions' ? { requestedPermissions: params.params } : {}),
      },
    },
  });
}

function providerOrigin(port: chrome.runtime.Port): string | null {
  const sender = port.sender;
  const candidates = [sender?.origin, sender?.url];
  for (const candidate of candidates) {
    if (!candidate || candidate === 'null') continue;
    try {
      const u = new URL(candidate);
      if (u.protocol === 'http:' || u.protocol === 'https:') return u.origin;
    } catch {
      /* try next */
    }
  }
  return null;
}

async function handleReadOnly(chain: ChainConfig, method: string, params: unknown[]): Promise<unknown> {
  if (method === 'eth_chainId') return toQuantity(chain.chainId);
  if (method === 'net_version') return String(chain.chainId);
  const url = chain.rpc[0];
  if (!url) throw new AppError('CHAIN_MISCONFIGURED', 'No RPC configured');
  return rpc(url, method, params, 25_000);
}

async function processProviderRequest(port: chrome.runtime.Port, state: ProviderPortState, id: string, method: string, params: unknown): Promise<void> {
  try {
    if (typeof method !== 'string' || !ALLOWED_PROVIDER_METHODS.has(method)) {
      throw PROVIDER_ERRORS.unsupportedMethod(String(method));
    }
    const settings = await store.getSettings();
    const chain = resolveChain(getChain(settings.selectedChainId), settings);
    const args: unknown[] = params === undefined || params === null ? [] : Array.isArray(params) ? params : [params];

    if ((READ_ONLY_PROVIDER_METHODS as readonly string[]).includes(method)) {
      const result = await handleReadOnly(chain, method, args);
      postProviderResponse(port, id, result);
      return;
    }

    if (method === 'eth_accounts') {
      const sites = await store.getSites();
      const vault = await loadVault();
      const address = vault && keyring.isUnlocked ? vault.publicMeta.accounts[vault.publicMeta.selectedIndex]?.address : null;
      postProviderResponse(port, id, address && sites[state.origin] ? [address] : []);
      return;
    }

    if (method === 'wallet_getPermissions') {
      const sites = await store.getSites();
      const address = selectedVaultAddress(await loadVault());
      postProviderResponse(port, id, address && sites[state.origin] ? [permissionFor(state.origin, address)] : []);
      return;
    }

    if (method === 'eth_requestAccounts' || method === 'wallet_requestPermissions') {
      if (state.pendingId) throw PROVIDER_ERRORS.requestPending();
      if (method === 'wallet_requestPermissions') parseWalletRequestPermissions(args);
      const argsForConnect = method === 'wallet_requestPermissions' ? args : [];
      if (!(await loadWalletCollection()) || !keyring.isUnlocked) {
        await deferConnect({ port, state, requestId: id, method, params: argsForConnect, origin: state.origin });
        return;
      }
      const { account } = await requireUnlocked();
      const sites = await store.getSites();
      if (sites[state.origin]) {
        postProviderResponse(port, id, connectRequestResult(method, state.origin, account.address));
        return;
      }
      await openConnectApproval({
        port,
        portState: state,
        requestId: id,
        method,
        params: argsForConnect,
        origin: state.origin,
        accountAddress: account.address,
        chain,
      });
      return;
    }

    const { account } = await requireUnlocked();
    const sites = await store.getSites();

    // EIP-3326 allows a dApp to request a network switch before connecting; all other sensitive methods require a connection.
    if (!sites[state.origin] && method !== 'wallet_switchEthereumChain') {
      throw PROVIDER_ERRORS.unauthorized('The requested account has not been authorized by the user. Connect first with eth_requestAccounts.');
    }

    if (method === 'wallet_switchEthereumChain') {
      const first = args[0] as { chainId?: unknown } | undefined;
      if (!first || typeof first.chainId !== 'string' || !/^0x[0-9a-fA-F]+$/.test(first.chainId)) throw PROVIDER_ERRORS.invalidParams('Expected [{ chainId: "0x..." }]');
      const targetId = Number(BigInt(first.chainId));
      const target = CHAINS.find((c) => c.chainId === targetId);
      if (!target) throw PROVIDER_ERRORS.unrecognizedChain(`Unrecognized chain ID ${first.chainId}`);
      if (target.chainId === chain.chainId) {
        postProviderResponse(port, id, null);
        return;
      }
      await openApproval({
        port, portState: state, requestId: id, kind: 'switch_chain', method, params: args, chain,
        summary: `Switch network from ${chain.name} to ${target.name}`,
        view: { targetChainId: target.chainId, targetChainName: target.name },
      });
      return;
    }

    if (method === 'personal_sign') {
      const { address, data } = parsePersonalSignParams(args);
      if (address.toLowerCase() !== account.address.toLowerCase()) throw PROVIDER_ERRORS.unauthorized('Requested signing account is not the selected account.');
      const text = hexToUtf8OrHex(data);
      const warnings: WarningItem[] = [];
      if (data.length === 66 || /^\\x19Ethereum Signed Message/i.test(text)) warnings.push({ code: 'SIGN_LOOKS_LIKE_TRANSACTION', severity: 'warn' });
      await openApproval({
        port, portState: state, requestId: id, kind: 'personal_sign', method, params: args, chain,
        summary: `Sign message with ${account.address}`,
        warnings,
        view: { signMessage: { address: account.address, text, raw: data } },
      });
      return;
    }

    if (method === 'eth_signTypedData_v4') {
      const { address, typedData } = parseTypedDataParams(args);
      if (address.toLowerCase() !== account.address.toLowerCase()) throw PROVIDER_ERRORS.unauthorized('Requested signing account is not the selected account.');
      const td = typedData as { domain?: { chainId?: unknown; name?: unknown; verifyingContract?: unknown }; primaryType?: unknown };
      if (td.domain?.chainId !== undefined && td.domain.chainId !== null) {
        let domainChainId: number;
        try {
          domainChainId = Number(BigInt(td.domain.chainId as string | number));
        } catch {
          throw PROVIDER_ERRORS.invalidParams('Invalid typed-data domain.chainId');
        }
        if (domainChainId !== chain.chainId) {
          throw PROVIDER_ERRORS.unauthorized(`Typed data is bound to chain ${domainChainId}, but the wallet is on ${chain.chainId}.`);
        }
      }
      await openApproval({
        port, portState: state, requestId: id, kind: 'typed_data', method, params: args, chain,
        summary: `Sign ${String(td.primaryType ?? 'typed')} typed data for ${String(td.domain?.name ?? td.domain?.verifyingContract ?? 'unknown domain')}`,
        warnings: td.domain ? [] : [{ code: 'TYPED_DATA_NO_DOMAIN', severity: 'warn' }],
        view: { typedData },
      });
      return;
    }

    if (method === 'eth_sendTransaction') {
      const raw = args[0] as Record<string, unknown> | undefined;
      if (!raw || typeof raw !== 'object') throw PROVIDER_ERRORS.invalidParams('Expected [transaction]');
      const from = typeof raw.from === 'string' && isAddress(raw.from) ? getAddress(raw.from) : null;
      if (!from || from.toLowerCase() !== account.address.toLowerCase()) throw PROVIDER_ERRORS.unauthorized('Transaction from address is not the selected connected account.');
      if (typeof raw.to !== 'string' || !isAddress(raw.to)) throw PROVIDER_ERRORS.invalidParams('Contract creation or invalid "to" is not supported in M1.');
      if (raw.type !== undefined && raw.type !== null) {
        const typeNum = Number(BigInt(raw.type as string | number));
        if (typeNum !== 2) throw PROVIDER_ERRORS.unsupported('Only EIP-1559 (type 2) transactions are supported via this provider.');
      }
      if (raw.gasPrice !== undefined && raw.maxFeePerGas === undefined) throw PROVIDER_ERRORS.unsupported('Legacy gasPrice transactions are not supported; send an EIP-1559 request.');
      const valueWei = raw.value === undefined ? 0n : hexToBigInt(raw.value as string);
      if (valueWei < 0n) throw PROVIDER_ERRORS.invalidParams('Invalid value');
      const dataRaw = raw.data ?? raw.input ?? '0x';
      if (typeof dataRaw !== 'string' || !/^0x([0-9a-fA-F]{2})*$/.test(dataRaw)) throw PROVIDER_ERRORS.invalidParams('Invalid transaction data');
      const data = dataRaw as Hex;
      const txs = await store.getTxs();
      const prepared = await prepareTransaction({ chain, from: account.address, to: raw.to, valueWei: valueWei.toString(), data, existingTxs: txs });
      const dappWarnings: WarningItem[] = [];
      const dappGas = raw.gas !== undefined ? hexToBigInt(raw.gas as string) : null;
      const dappMaxFee = raw.maxFeePerGas !== undefined ? hexToBigInt(raw.maxFeePerGas as string) : null;
      const approvalParams = {
        transaction: raw,
        walletQuote: { gasLimit: prepared.gasLimit, maxFeePerGas: prepared.maxFeePerGas, maxPriorityFeePerGas: prepared.maxPriorityFeePerGas },
        dappSuggestions: { gas: dappGas?.toString() ?? null, maxFeePerGas: dappMaxFee?.toString() ?? null },
      };
      await openApproval({
        port, portState: state, requestId: id, kind: 'sendTransaction', method, params: args, chain,
        summary: prepared.summary.kind === 'native_transfer' ? `Send ${prepared.summary.amount} ${chain.nativeCurrency.symbol} to ${prepared.to}` : `Call ${prepared.to}${prepared.summary.functionName ? ` (${prepared.summary.functionName})` : ''}`,
        warnings: [...prepared.warnings, ...dappWarnings],
        preparedTx: prepared,
        view: { params: approvalParams },
        txParams: { to: prepared.to, valueWei: prepared.valueWei, data: prepared.data },
      });
      return;
    }

    throw PROVIDER_ERRORS.unsupportedMethod(method);
  } catch (error) {
    // Approval-opening errors happen before a pending record is fully registered; clear any half state.
    if (state.pendingId && !pendingRequests.has(state.pendingId)) state.pendingId = null;
    postProviderError(port, id, error);
  }
}

function parsePersonalSignParams(args: unknown[]): { address: string; data: Hex } {
  if (args.length < 2 || typeof args[0] !== 'string' || typeof args[1] !== 'string') throw PROVIDER_ERRORS.invalidParams('personal_sign expects [data, address]');
  const looksAddress = (s: string) => /^0x[0-9a-fA-F]{40}$/.test(s);
  let address: string;
  let data: string;
  if (looksAddress(args[0]) && !looksAddress(args[1])) {
    address = args[0];
    data = args[1];
  } else {
    data = args[0];
    address = args[1];
  }
  if (!isAddress(address)) throw PROVIDER_ERRORS.invalidParams('Invalid address');
  if (!/^0x([0-9a-fA-F]{2})*$/.test(data)) throw PROVIDER_ERRORS.invalidParams('Message must be a 0x-prefixed hex string');
  return { address: getAddress(address), data: data as Hex };
}

function parseTypedDataParams(args: unknown[]): { address: string; typedData: unknown } {
  if (args.length < 2 || typeof args[0] !== 'string') throw PROVIDER_ERRORS.invalidParams('eth_signTypedData_v4 expects [address, typedData]');
  if (!isAddress(args[0])) throw PROVIDER_ERRORS.invalidParams('Invalid address');
  let typedData: unknown = args[1];
  if (typeof typedData === 'string') {
    try {
      typedData = JSON.parse(typedData) as unknown;
    } catch {
      throw PROVIDER_ERRORS.invalidParams('Typed data is not valid JSON');
    }
  }
  if (!typedData || typeof typedData !== 'object') throw PROVIDER_ERRORS.invalidParams('Typed data must be an object');
  const td = typedData as { domain?: unknown; types?: unknown; primaryType?: unknown; message?: unknown };
  if (!td.types || typeof td.types !== 'object' || typeof td.primaryType !== 'string' || !td.message || typeof td.message !== 'object') {
    throw PROVIDER_ERRORS.invalidParams('Typed data is missing types, primaryType or message');
  }
  return { address: getAddress(args[0]), typedData };
}

async function resolvePending(id: string, approve: boolean, phishingAcknowledged = false): Promise<void> {
  const record = pendingRequests.get(id);
  if (!record) throw new AppError('REQUEST_EXPIRED', 'Request no longer exists');
  const state = record.port ? providerPorts.get(record.port) : undefined;
  if (Date.now() > record.view.expiresAt) {
    postProviderError(record.port, record.providerRequestId, new ProviderError(4001, 'Request expired.'));
    cleanupPending(id, record, state);
    throw new AppError('REQUEST_EXPIRED', 'Request expired');
  }
  if (approve && record.view.phishing.level === 'block' && !phishingAcknowledged) {
    throw new AppError('PHISHING_ACK_REQUIRED', 'This site looks like an impostor. Acknowledge the warning before approving.');
  }
  try {
    if (!approve) throw PROVIDER_ERRORS.userRejected();
    let result: unknown = null;
    const { vault, settings, account } = await requireUnlocked();
    const chain = resolveChain(getChain(settings.selectedChainId), settings);
    if (record.view.kind === 'connect') {
      const sites = await store.getSites();
      sites[record.view.origin] = { origin: record.view.origin, connectedAt: new Date().toISOString() };
      await store.setSites(sites);
      result = connectRequestResult(record.view.method, record.view.origin, account.address);
      void vault;
    } else if (record.view.kind === 'switch_chain') {
      const targetId = record.view.targetChainId as number;
      const target = getChain(targetId);
      settings.selectedChainId = target.chainId;
      await store.setSettings(settings);
      result = null;
    } else if (record.view.kind === 'personal_sign') {
      const message = record.view.signMessage;
      if (!message) throw new AppError('INVALID_REQUEST', 'Missing message');
      result = await keyring.signMessage(accountIndex(vault, message.address), message.raw);
    } else if (record.view.kind === 'typed_data') {
      const parsed = parseTypedDataParams(Array.isArray(record.view.params) ? record.view.params : []);
      result = await keyring.signTypedData(accountIndex(vault, parsed.address), record.view.typedData);
    } else if (record.view.kind === 'sendTransaction') {
      if (!record.txParams || !record.view.preparedTx) throw new AppError('INVALID_REQUEST', 'Missing transaction parameters');
      const txFrom = record.view.preparedTx.from;
      const txs = await store.getTxs();
      const sent = await signAndBroadcast({
        chain, keyring, accountIndex: accountIndex(vault, txFrom), from: txFrom,
        to: record.txParams.to, valueWei: record.txParams.valueWei, data: record.txParams.data,
        existingTxs: txs, setTxs: (next) => store.setTxs(next), source: 'dapp', origin: record.view.origin,
      });
      result = sent.hash;
      scheduleQuickPoll(2500);
    }
    postProviderResponse(record.port, record.providerRequestId, result);
    cleanupPending(id, record, state);
    if (record.view.kind === 'connect') await broadcastAccounts();
    if (record.view.kind === 'switch_chain') await broadcastChain();
    await notifyState();
  } catch (error) {
    if (error instanceof ProviderError && error.code === 4001) {
      postProviderError(record.port, record.providerRequestId, error);
      cleanupPending(id, record, state);
      await notifyState();
      return;
    }
    postProviderError(record.port, record.providerRequestId, error);
    cleanupPending(id, record, state);
    await notifyState();
    throw new AppError('DAPP_REQUEST_FAILED', error instanceof Error ? error.message : 'Request failed');
  }
}

function accountIndex(vault: VaultV1, address: string): number {
  const found = vault.publicMeta.accounts.find((a) => a.address.toLowerCase() === address.toLowerCase());
  if (!found) throw new AppError('ACCOUNT_NOT_FOUND', 'Account not found');
  return found.index;
}

function cleanupPending(id: string, record: PendingRecord, portState: { pendingId: string | null } | undefined): void {
  pendingRequests.delete(id);
  if (portState?.pendingId === id) portState.pendingId = null;
  closeApprovalWindow(record.windowId);
}

async function refreshAllActive(): Promise<void> {
  const txs = await store.getTxs();
  let next = txs;
  let changed = false;
  for (const chain of CHAINS) {
    try {
      const res = await refreshTransactions(chain, next);
      next = res.txs;
      if (res.changed) changed = true;
    } catch {
      /* one chain failing must not stop others */
    }
  }
  if (changed) {
    await store.setTxs(next);
    await notifyState();
  }
}

function scheduleQuickPoll(delayMs = 3000): void {
  if (quickPollTimer) clearTimeout(quickPollTimer);
  quickPollTimer = setTimeout(() => {
    void (async () => {
      await refreshAllActive();
      const txs = await store.getTxs();
      if (txs.some((t) => t.status === 'pending' || t.status === 'included')) scheduleQuickPoll(3500);
    })();
  }, delayMs);
}

async function ensureTxAlarm(): Promise<void> {
  try {
    const existing = await chrome.alarms.get(TX_POLL_ALARM);
    if (!existing) await chrome.alarms.create(TX_POLL_ALARM, { periodInMinutes: 1 });
  } catch {
    /* ignore */
  }
}

// The switch below narrows UiRequest and validates every field at runtime; callers inside the extension
// page trust boundary receive the typed result described by UiRequestMap.
async function handleUi(request: UiRequest): Promise<unknown> {
  switch (request.type) {
    case 'wallet.state':
      return (await getWalletState()) as never;
    case 'wallet.createVault': {
      if (await loadWalletCollection()) throw new AppError('ALREADY_INITIALIZED', 'Wallet already exists');
      assertPasswordPolicy(request.password);
      if (request.wordCount !== 12 && request.wordCount !== 24) throw new AppError('INVALID_WORD_COUNT', 'Word count must be 12 or 24');
      const mnemonic = generateMnemonicPhrase(request.wordCount);
      const account = deriveAccountInfo(mnemonic, 0);
      const accounts: AccountMeta[] = [{ index: 0, address: account.address, name: 'Account 1' }];
      const vault = await encryptVault({ mnemonic, password: request.password, accounts, selectedIndex: 0, backupConfirmed: false });
      await store.setWallets(migrateLegacyVault(vault));
      keyring.unlock(mnemonic);
      unlockedMnemonics.clear();
      unlockedMnemonics.set(vault.vaultId, mnemonic);
      await resetPasswordFailures();
      backupSession = null;
      ensureBackupSession();
      touchActivitySoon();
      await broadcastAccounts();
      await notifyState();
      await resumeDeferredConnects();
      return (await getWalletState()) as never;
    }
    case 'wallet.importVault': {
      if (await loadWalletCollection()) throw new AppError('ALREADY_INITIALIZED', 'Wallet already exists');
      assertPasswordPolicy(request.password);
      const mnemonic = normalizeMnemonic(request.mnemonic);
      if (!isValidMnemonic(mnemonic)) throw new AppError('INVALID_MNEMONIC', 'Mnemonic is invalid (check words and checksum)');
      const account = deriveAccountInfo(mnemonic, 0);
      const accounts: AccountMeta[] = [{ index: 0, address: account.address, name: 'Account 1' }];
      const vault = await encryptVault({ mnemonic, password: request.password, accounts, selectedIndex: 0, backupConfirmed: true });
      await store.setWallets(migrateLegacyVault(vault));
      keyring.unlock(mnemonic);
      unlockedMnemonics.clear();
      unlockedMnemonics.set(vault.vaultId, mnemonic);
      await resetPasswordFailures();
      backupSession = null;
      touchActivitySoon();
      await broadcastAccounts();
      await notifyState();
      await resumeDeferredConnects();
      return (await getWalletState()) as never;
    }
    case 'wallet.createAdditional': {
      const { collection } = await requireUnlocked();
      if (pendingRequests.size > 0) throw new AppError('PENDING_REQUESTS', 'Resolve pending dApp requests before adding a wallet');
      if (collection.wallets.length >= MAX_WALLETS) throw new AppError('MAX_WALLETS', `At most ${MAX_WALLETS} wallets are supported`);
      if (request.wordCount !== 12 && request.wordCount !== 24) throw new AppError('INVALID_WORD_COUNT', 'Word count must be 12 or 24');
      await verifyPasswordForReveal(request.password);
      const mnemonic = generateMnemonicPhrase(request.wordCount);
      const account = deriveAccountInfo(mnemonic, 0);
      const vault = await encryptVault({
        mnemonic, password: request.password, accounts: [{ index: 0, address: account.address, name: 'Account 1' }], selectedIndex: 0, backupConfirmed: false,
      });
      const name = uniqueWalletName(collection, request.name);
      collection.wallets.push({ id: vault.vaultId, name, createdAt: vault.createdAt, vault });
      collection.activeWalletId = vault.vaultId;
      await store.setWallets(collection);
      unlockedMnemonics.set(vault.vaultId, mnemonic);
      keyring.unlock(mnemonic);
      backupSession = null;
      ensureBackupSession();
      revealSessions.clear();
      touchActivitySoon();
      await broadcastAccounts();
      await notifyState();
      return (await getWalletState()) as never;
    }
    case 'wallet.importAdditional': {
      const { collection } = await requireUnlocked();
      if (pendingRequests.size > 0) throw new AppError('PENDING_REQUESTS', 'Resolve pending dApp requests before adding a wallet');
      if (collection.wallets.length >= MAX_WALLETS) throw new AppError('MAX_WALLETS', `At most ${MAX_WALLETS} wallets are supported`);
      await verifyPasswordForReveal(request.password);
      const mnemonic = normalizeMnemonic(request.mnemonic);
      if (!isValidMnemonic(mnemonic)) throw new AppError('INVALID_MNEMONIC', 'Mnemonic is invalid (check words and checksum)');
      for (const existing of unlockedMnemonics.values()) {
        if (existing === mnemonic) throw new AppError('DUPLICATE_WALLET', 'This recovery phrase is already added');
      }
      const account = deriveAccountInfo(mnemonic, 0);
      const vault = await encryptVault({
        mnemonic, password: request.password, accounts: [{ index: 0, address: account.address, name: 'Account 1' }], selectedIndex: 0, backupConfirmed: true,
      });
      const name = uniqueWalletName(collection, request.name);
      collection.wallets.push({ id: vault.vaultId, name, createdAt: vault.createdAt, vault });
      collection.activeWalletId = vault.vaultId;
      await store.setWallets(collection);
      unlockedMnemonics.set(vault.vaultId, mnemonic);
      keyring.unlock(mnemonic);
      backupSession = null;
      revealSessions.clear();
      touchActivitySoon();
      await broadcastAccounts();
      await notifyState();
      return (await getWalletState()) as never;
    }
    case 'wallet.selectWallet': {
      const { collection } = await requireUnlocked();
      if (pendingRequests.size > 0) throw new AppError('PENDING_REQUESTS', 'Resolve pending dApp requests before switching wallets');
      const target = walletById(collection, request.walletId);
      if (!target) throw new AppError('WALLET_NOT_FOUND', 'Wallet not found');
      if (target.id === collection.activeWalletId) return (await getWalletState()) as never;
      const mnemonic = unlockedMnemonics.get(target.id);
      if (!mnemonic) throw new AppError('LOCKED', 'Wallet is locked. Unlock again to switch wallets');
      try {
        const verify = new Keyring();
        verify.unlock(mnemonic);
        verify.verifyAccounts(target.vault.publicMeta.accounts);
        keyring.unlock(mnemonic);
      } catch (error) {
        keyring.lock();
        unlockedMnemonics.clear();
        throw error;
      }
      collection.activeWalletId = target.id;
      await store.setWallets(collection);
      backupSession = null;
      revealSessions.clear();
      if (!target.vault.publicMeta.backupConfirmed) ensureBackupSession();
      touchActivitySoon();
      await broadcastAccounts();
      await notifyState();
      return (await getWalletState()) as never;
    }
    case 'wallet.unlock': {
      const collection = await loadWalletCollection();
      if (!collection) throw new AppError('NOT_INITIALIZED', 'Wallet is not initialized');
      if (keyring.isUnlocked) return (await getWalletState()) as never;
      await checkBackoff();
      const decrypted = new Map<string, string>();
      try {
        for (const entry of collection.wallets) {
          const mnemonic = (await decryptVault(entry.vault, request.password)).mnemonic;
          const verify = new Keyring();
          verify.unlock(mnemonic);
          verify.verifyAccounts(entry.vault.publicMeta.accounts);
          decrypted.set(entry.id, mnemonic);
        }
      } catch (error) {
        if (error instanceof AppError && (error.code === 'VAULT_DECRYPT_FAILED' || error.code === 'INVALID_PASSWORD')) {
          const delay = await recordPasswordFailure();
          throw new AppError('INVALID_PASSWORD', delay > 0 ? `Invalid password. Try again in ${Math.ceil(delay / 1000)}s` : 'Invalid password');
        }
        keyring.lock();
        unlockedMnemonics.clear();
        throw error;
      }
      const vault = activeWallet(collection).vault;
      const mnemonic = decrypted.get(collection.activeWalletId);
      if (!mnemonic) throw new AppError('VAULT_CORRUPT', 'Active wallet secret is missing');
      try {
        keyring.unlock(mnemonic);
        keyring.verifyAccounts(vault.publicMeta.accounts);
      } catch (error) {
        keyring.lock();
        unlockedMnemonics.clear();
        throw error;
      }
      unlockedMnemonics.clear();
      for (const [id, value] of decrypted) unlockedMnemonics.set(id, value);
      await resetPasswordFailures();
      backupSession = vault.publicMeta.backupConfirmed ? null : ensureBackupSession();
      touchActivitySoon();
      await broadcastAccounts();
      await notifyState();
      await resumeDeferredConnects();
      return (await getWalletState()) as never;
    }
    case 'wallet.lock': {
      await lockWallet();
      return (await getWalletState()) as never;
    }
    case 'wallet.backupWord': {
      const vault = await loadVault();
      if (!vault || !keyring.isUnlocked) throw new AppError('LOCKED', 'Wallet is locked');
      const session = backupSession;
      if (!session || session.id !== request.sessionId || session.expiresAt <= Date.now()) throw new AppError('BACKUP_SESSION_EXPIRED', 'Backup session expired');
      if (!Number.isInteger(request.index) || request.index < 0 || request.index >= session.wordCount) throw new AppError('INVALID_WORD_INDEX', 'Invalid word index');
      session.revealed.add(request.index);
      return { word: keyring.word(request.index) } as never;
    }
    case 'wallet.confirmBackup': {
      const vault = await loadVault();
      if (!vault || !keyring.isUnlocked) throw new AppError('LOCKED', 'Wallet is locked');
      const session = backupSession;
      if (!session || session.id !== request.sessionId || session.expiresAt <= Date.now()) throw new AppError('BACKUP_SESSION_EXPIRED', 'Backup session expired');
      if (!Array.isArray(request.answers) || request.answers.length !== session.challengeIndices.length) throw new AppError('BACKUP_MISMATCH', 'Answer all challenge words');
      for (const idx of session.challengeIndices) {
        const answer = request.answers.find((a) => a.index === idx);
        if (!answer || normalizeMnemonic(answer.word) !== keyring.word(idx)) throw new AppError('BACKUP_MISMATCH', 'One or more challenge words are incorrect');
      }
      vault.publicMeta.backupConfirmed = true;
      await saveVault(vault);
      backupSession = null;
      touchActivitySoon();
      await notifyState();
      return (await getWalletState()) as never;
    }
    case 'wallet.startReveal': {
      if (!keyring.isUnlocked) throw new AppError('LOCKED', 'Wallet is locked');
      await verifyPasswordForReveal(request.password);
      const id = randomHex(16);
      revealSessions.set(id, { expiresAt: Date.now() + REVEAL_TTL_MS });
      touchActivitySoon();
      return { sessionId: id, wordCount: keyring.wordCount(), expiresAt: Date.now() + REVEAL_TTL_MS } as never;
    }
    case 'wallet.revealWord': {
      if (!keyring.isUnlocked) throw new AppError('LOCKED', 'Wallet is locked');
      const session = revealSessions.get(request.sessionId);
      if (!session || session.expiresAt <= Date.now()) {
        revealSessions.delete(request.sessionId);
        throw new AppError('REVEAL_SESSION_EXPIRED', 'Reveal session expired');
      }
      if (!Number.isInteger(request.index) || request.index < 0 || request.index >= keyring.wordCount()) throw new AppError('INVALID_WORD_INDEX', 'Invalid word index');
      return { word: keyring.word(request.index) } as never;
    }
    case 'wallet.endReveal': {
      revealSessions.delete(request.sessionId);
      return { ok: true } as never;
    }
    case 'wallet.addAccount': {
      const { vault } = await requireUnlocked();
      const nextIndex = vault.publicMeta.accounts.reduce((m, a) => Math.max(m, a.index), -1) + 1;
      if (nextIndex >= MAX_ACCOUNTS) throw new AppError('MAX_ACCOUNTS', `At most ${MAX_ACCOUNTS} accounts are supported`);
      const address = keyring.deriveNewAccount(nextIndex).address;
      const name = sanitizeAccountName(request.name, `Account ${nextIndex + 1}`);
      vault.publicMeta.accounts.push({ index: nextIndex, address, name });
      vault.publicMeta.selectedIndex = vault.publicMeta.accounts.length - 1;
      await saveVault(vault);
      touchActivitySoon();
      await broadcastAccounts();
      await notifyState();
      return (await getWalletState()) as never;
    }
    case 'wallet.renameAccount': {
      const { vault } = await requireUnlocked();
      const account = vault.publicMeta.accounts.find((a) => a.index === request.index);
      if (!account) throw new AppError('ACCOUNT_NOT_FOUND', 'Account not found');
      account.name = sanitizeAccountName(request.name, account.name);
      await saveVault(vault);
      await notifyState();
      return (await getWalletState()) as never;
    }
    case 'wallet.selectAccount': {
      const { vault } = await requireUnlocked();
      if (!vault.publicMeta.accounts.some((a) => a.index === request.index)) throw new AppError('ACCOUNT_NOT_FOUND', 'Account not found');
      vault.publicMeta.selectedIndex = vault.publicMeta.accounts.findIndex((a) => a.index === request.index);
      await saveVault(vault);
      touchActivitySoon();
      await broadcastAccounts();
      await notifyState();
      return (await getWalletState()) as never;
    }
    case 'wallet.selectChain': {
      await requireUnlocked();
      const chain = CHAINS.find((c) => c.chainId === request.chainId);
      if (!chain) throw new AppError('UNSUPPORTED_CHAIN', `Unsupported chain ${request.chainId}`);
      const settings = await store.getSettings();
      settings.selectedChainId = chain.chainId;
      await store.setSettings(settings);
      touchActivitySoon();
      await broadcastChain();
      await notifyState();
      return (await getWalletState()) as never;
    }
    case 'wallet.updateSettings': {
      const settings = await store.getSettings();
      const patch = request.patch ?? {};
      if (patch.locale !== undefined) {
        if (!['zh-CN', 'en-US'].includes(patch.locale)) throw new AppError('INVALID_SETTING', 'Unsupported locale');
        settings.locale = patch.locale;
      }
      if (patch.autoLockMinutes !== undefined) {
        if (![1, 5, 15, 30, 60].includes(patch.autoLockMinutes)) throw new AppError('INVALID_SETTING', 'Unsupported auto-lock interval');
        settings.autoLockMinutes = patch.autoLockMinutes;
      }
      if (patch.etherscanApiKey !== undefined) {
        const key = patch.etherscanApiKey.trim();
        if (key) settings.etherscanApiKey = key;
        else delete settings.etherscanApiKey;
      }
      if (patch.privacyMode !== undefined) {
        if (typeof patch.privacyMode !== 'boolean') throw new AppError('INVALID_SETTING', 'privacyMode must be boolean');
        settings.privacyMode = patch.privacyMode;
      }
      if (patch.customRpc !== undefined) {
        const target = CHAINS.find((c) => c.chainId === patch.customRpc?.chainId);
        if (!target) throw new AppError('UNSUPPORTED_CHAIN', 'Unsupported chain');
        settings.rpcOverrides ??= {};
        const key = String(target.chainId);
        const urlInput = patch.customRpc.url;
        if (urlInput === null || urlInput.trim() === '') {
          delete settings.rpcOverrides[key];
        } else {
          const check = validateRpcUrl(urlInput);
          if (!check.ok || !check.normalizedUrl) throw new AppError(check.error ?? 'RPC_URL_INVALID', 'Invalid custom RPC URL');
          let remoteChainId: bigint;
          try {
            remoteChainId = hexToBigInt(await rpc<string>(check.normalizedUrl, 'eth_chainId', [], 8000));
          } catch {
            throw new AppError('RPC_CHECK_FAILED', 'Could not reach the custom RPC endpoint');
          }
          if (remoteChainId !== BigInt(target.chainId)) {
            throw new AppError('RPC_CHAIN_MISMATCH', `Custom RPC reports chain ID ${remoteChainId.toString()}, expected ${target.chainId}`);
          }
          settings.rpcOverrides[key] = check.normalizedUrl;
        }
      }
      if (patch.bundlerUrl !== undefined) {
        const input = (patch.bundlerUrl ?? '').trim();
        settings.bundlerUrl = input ? await verifyBundlerUrl(input) : '';
      }
      await store.setSettings(settings);
      if (keyring.isUnlocked) touchActivitySoon();
      await notifyState();
      return (await getWalletState()) as never;
    }
    case 'assets.balances': {
      const { vault, account, settings } = await requireUnlocked();
      const results = await Promise.allSettled(
        CHAINS.map(async (baseChain) => {
          const chain = resolveChain(baseChain, settings);
          return {
            chainId: chain.chainId,
            symbol: chain.nativeCurrency.symbol,
            balanceWei: hexToBigInt(await rpc<string>(chain.rpc[0] as string, 'eth_getBalance', [account.address, 'latest'])).toString(),
          };
        }),
      );
      const items: { chainId: number; symbol: string; balanceWei: string }[] = [];
      const errors: Array<{ chainId: number; message: string }> = [];
      results.forEach((res, i) => {
        const chain = CHAINS[i] as ChainConfig;
        if (res.status === 'fulfilled') items.push(res.value);
        else errors.push({ chainId: chain.chainId, message: res.reason instanceof Error ? res.reason.message : String(res.reason) });
      });
      void vault;
      return { address: account.address, items, errors } as never;
    }
    case 'tx.prepare': {
      const { account, settings } = await requireUnlocked();
      const chain = resolveChain(getChain(request.chainId), settings);
      const txs = await store.getTxs();
      const prepared = await prepareTransaction({ chain, from: account.address, to: request.to, valueWei: request.valueWei, data: request.data, overrides: request.overrides, existingTxs: txs });
      return prepared as never;
    }
    case 'tx.send': {
      const { vault, account, settings } = await requireUnlocked();
      const chain = resolveChain(getChain(request.chainId), settings);
      const txs = await store.getTxs();
      const record = await signAndBroadcast({
        chain, keyring, accountIndex: accountIndex(vault, account.address), from: account.address,
        to: request.to, valueWei: request.valueWei, data: request.data, overrides: request.overrides,
        existingTxs: txs, setTxs: (next) => store.setTxs(next), source: 'wallet',
      });
      touchActivitySoon();
      await ensureTxAlarm();
      scheduleQuickPoll(2500);
      return record as never;
    }
    case 'tx.replacementQuote':
    case 'tx.replace': {
      const { vault, account, settings } = await requireUnlocked();
      const chain = resolveChain(getChain(request.chainId), settings);
      const txs = await store.getTxs();
      const original = txs.find((t) => t.hash?.toLowerCase() === request.hash.toLowerCase() && t.chainId === request.chainId);
      if (!original) throw new AppError('REPLACEMENT_NOT_ALLOWED', 'Pending transaction was not found in local records');
      if (original.from.toLowerCase() !== account.address.toLowerCase()) throw new AppError('REPLACEMENT_NOT_ALLOWED', 'Only transactions from the selected account can be replaced');
      if (request.type === 'tx.replacementQuote') {
        return (await prepareReplacement({ chain, original, mode: request.mode, overrides: request.overrides, existingTxs: txs })) as never;
      }
      const record = await replaceTransaction({
        chain, keyring, accountIndex: accountIndex(vault, original.from), original, mode: request.mode,
        overrides: request.overrides, existingTxs: txs, setTxs: (next) => store.setTxs(next),
      });
      touchActivitySoon();
      await ensureTxAlarm();
      scheduleQuickPoll(1500);
      return record as never;
    }
    case 'tx.activity': {
      const { account, settings } = await requireUnlocked();
      const chain = resolveChain(getChain(request.chainId), settings);
      const txs = await store.getTxs();
      const activity = await getActivity({ chain, address: account.address, localTxs: txs, settings, refresh: true });
      await store.setTxs(activity.allTxs);
      if (activity.response.items.some((t) => t.status === 'pending' || t.status === 'included')) scheduleQuickPoll(3000);
      return activity.response as never;
    }
    case 'dapp.getPending': {
      const record = pendingRequests.get(request.id);
      if (!record) throw new AppError('REQUEST_EXPIRED', 'Request no longer exists');
      if (Date.now() > record.view.expiresAt) {
        postProviderError(record.port, record.providerRequestId, new ProviderError(4001, 'Request expired.'));
        const state = record.port ? providerPorts.get(record.port) : undefined;
        cleanupPending(request.id, record, state);
        throw new AppError('REQUEST_EXPIRED', 'Request expired');
      }
      return record.view as never;
    }
    case 'dapp.resolve': {
      await resolvePending(request.id, request.approve, request.phishingAcknowledged === true);
      return { ok: true } as never;
    }
    case 'smart.state': {
      const { settings, collection } = await requireUnlocked();
      return (await getSmartState(smartDeps(settings, collection))) as never;
    }
    case 'smart.preparePasskey': {
      await requireUnlocked();
      return (await preparePasskeyRegistration(chrome.runtime.id)) as never;
    }
    case 'smart.completePasskey': {
      const { settings, collection } = await requireUnlocked();
      const result = await completePasskeyRegistration(smartDeps(settings, collection), chrome.runtime.id, request.requestId, request.credential, request.label);
      await notifyState();
      return result as never;
    }
    case 'smart.preparePasskeyUserOp': {
      const { settings, collection } = await requireUnlocked();
      return (await preparePasskeyUserOp(smartDeps(settings, collection), { accountId: request.accountId, to: request.to, valueWei: request.valueWei })) as never;
    }
    case 'smart.submitPasskeyUserOp': {
      const { settings, collection } = await requireUnlocked();
      const op = await submitPasskeyUserOp(smartDeps(settings, collection), request.requestId, request.assertion);
      touchActivitySoon();
      return { op } as never;
    }
    case 'smart.sendEcdsaUserOp': {
      const { settings, collection } = await requireUnlocked();
      const op = await sendEcdsaUserOp(smartDeps(settings, collection), keyring, { accountId: request.accountId, to: request.to, valueWei: request.valueWei });
      touchActivitySoon();
      return { op } as never;
    }
    case 'smart.upgradeCurrentEoa': {
      const { vault, settings, account, collection } = await requireUnlocked();
      const result = await upgradeCurrentEoa(smartDeps(settings, collection), keyring, accountIndex(vault, account.address), account.address);
      touchActivitySoon();
      await notifyState();
      return result as never;
    }
    case 'smart.refreshOps': {
      const { settings, collection } = await requireUnlocked();
      return (await getSmartState(smartDeps(settings, collection))) as never;
    }
    default:
      throw new AppError('UNKNOWN_REQUEST', 'Unknown wallet request');
  }
}

function sanitizeAccountName(name: string | undefined, fallback: string): string {
  const clean = (name ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 32);
  return clean || fallback;
}

function isExtensionPageSender(sender: chrome.runtime.MessageSender): boolean {
  // Only this extension's own pages (popup/approval) may use the internal UI channel. Content scripts
  // carry the web page URL in sender.url, so they are rejected; dApps reach the wallet only via the
  // provider port and its strict method whitelist.
  if (sender.id !== chrome.runtime.id) return false;
  const base = chrome.runtime.getURL('');
  if (typeof sender.url === 'string' && sender.url.startsWith(base)) return true;
  if (!sender.tab && typeof sender.origin === 'string' && sender.origin === `chrome-extension://${chrome.runtime.id}`) return true;
  return false;
}

chrome.runtime.onMessage.addListener((message: unknown, sender: chrome.runtime.MessageSender, sendResponse: (response: unknown) => void) => {
  if (!isUiEnvelope(message)) return false;
  if (!isExtensionPageSender(sender)) {
    sendResponse({ ok: false, error: { code: 'UNAUTHORIZED', message: 'Untrusted sender' } });
    return true;
  }
  handleUi(message.request)
    .then((result) => sendResponse({ ok: true, result }))
    .catch((error) => sendResponse({ ok: false, error: errorToJSON(error) }));
  return true;
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== PROVIDER_PORT_NAME) {
    port.disconnect();
    return;
  }
  const origin = providerOrigin(port);
  if (!origin) {
    port.disconnect();
    return;
  }
  const state = { origin, pendingId: null as string | null };
  providerPorts.set(port, state);
  try {
    port.postMessage({ type: 'event', event: 'connect', data: { chainId: null } } satisfies ProviderPortOutbound);
  } catch {
    /* ignore */
  }
  port.onMessage.addListener((msg: unknown) => {
    const m = msg as Partial<ProviderPortRequest> | null;
    if (!m || m.type !== 'request' || typeof m.id !== 'string' || typeof m.method !== 'string') return;
    void processProviderRequest(port, state, m.id, m.method, m.params);
  });
  port.onDisconnect.addListener(() => {
    if (state.pendingId) {
      const record = pendingRequests.get(state.pendingId);
      if (record) {
        pendingRequests.delete(state.pendingId);
        closeApprovalWindow(record.windowId);
      } else if (deferredConnects.has(state.pendingId)) {
        takeDeferred(state.pendingId);
      }
    }
    providerPorts.delete(port);
  });
});

chrome.windows.onRemoved.addListener((windowId) => {
  const deferredId = deferredConnectWindows.get(windowId);
  if (deferredId) {
    deferredConnectWindows.delete(windowId);
    rejectDeferred(deferredId, PROVIDER_ERRORS.userRejected());
    return;
  }
  const id = approvalWindows.get(windowId);
  if (!id) return;
  approvalWindows.delete(windowId);
  const record = pendingRequests.get(id);
  if (!record) return;
  const state = record.port ? providerPorts.get(record.port) : undefined;
  postProviderError(record.port, record.providerRequestId, PROVIDER_ERRORS.userRejected());
  cleanupPending(id, record, state);
  void notifyState();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === AUTO_LOCK_ALARM) {
    void (async () => {
      if (keyring.isUnlocked) await lockWallet();
    })();
  } else if (alarm.name === TX_POLL_ALARM) {
    void refreshAllActive();
  }
});

chrome.runtime.onInstalled.addListener(() => {
  void ensureTxAlarm();
});
chrome.runtime.onStartup.addListener(() => {
  void ensureTxAlarm();
});
void ensureTxAlarm();

// Keep TypeScript aware that UI_CHANNEL is the only accepted internal message channel.
void UI_CHANNEL;
void formatAssetAmount;
void safeJsonStringify;
