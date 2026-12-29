import type { ApiResult, BalancesResponse, DappRequestView, HistoryResponse, Hex, PreparedTx, ReplacementMode, ReplacementQuote, SmartAccountRecord, SmartOpRecord, SmartState, TxRecord, WalletState, WebAuthnAssertionJSON, WebAuthnAttestationJSON, WebAuthnCreationOptionsJSON, WebAuthnRequestOptionsJSON } from './types';

export interface TxOverrides {
  gasLimit?: string;
  maxFeePerGas?: string;
  maxPriorityFeePerGas?: string;
}

export interface SettingsPatch {
  locale?: 'zh-CN' | 'en-US';
  autoLockMinutes?: number;
  /** Omit to leave unchanged; empty string clears the stored key. */
  etherscanApiKey?: string;
  privacyMode?: boolean;
  /** url=null restores the built-in RPC; host permission is requested by the popup before this call. */
  customRpc?: { chainId: number; url: string | null };
  /** null/empty clears the bundler URL. */
  bundlerUrl?: string | null;
}

export type UiRequest =
  | { type: 'wallet.state' }
  | { type: 'wallet.createVault'; password: string; wordCount: 12 | 24 }
  | { type: 'wallet.importVault'; password: string; mnemonic: string }
  | { type: 'wallet.createAdditional'; password: string; wordCount: 12 | 24; name?: string }
  | { type: 'wallet.importAdditional'; password: string; mnemonic: string; name?: string }
  | { type: 'wallet.selectWallet'; walletId: string }
  | { type: 'wallet.unlock'; password: string }
  | { type: 'wallet.lock' }
  | { type: 'wallet.backupWord'; sessionId: string; index: number }
  | { type: 'wallet.confirmBackup'; sessionId: string; answers: Array<{ index: number; word: string }> }
  | { type: 'wallet.startReveal'; password: string }
  | { type: 'wallet.revealWord'; sessionId: string; index: number }
  | { type: 'wallet.endReveal'; sessionId: string }
  | { type: 'wallet.addAccount'; name?: string }
  | { type: 'wallet.renameAccount'; index: number; name: string }
  | { type: 'wallet.selectAccount'; index: number }
  | { type: 'wallet.selectChain'; chainId: number }
  | { type: 'wallet.updateSettings'; patch: SettingsPatch }
  | { type: 'assets.balances' }
  | { type: 'tx.prepare'; chainId: number; to: string; valueWei: string; data?: Hex; overrides?: TxOverrides }
  | { type: 'tx.send'; chainId: number; to: string; valueWei: string; data?: Hex; overrides?: TxOverrides }
  | { type: 'tx.replacementQuote'; chainId: number; hash: string; mode: ReplacementMode; overrides?: TxOverrides }
  | { type: 'tx.replace'; chainId: number; hash: string; mode: ReplacementMode; overrides?: TxOverrides }
  | { type: 'tx.activity'; chainId: number }
  | { type: 'dapp.getPending'; id: string }
  | { type: 'dapp.resolve'; id: string; approve: boolean; phishingAcknowledged?: boolean }
  | { type: 'smart.state' }
  | { type: 'smart.preparePasskey' }
  | { type: 'smart.completePasskey'; requestId: string; credential: WebAuthnAttestationJSON; label?: string }
  | { type: 'smart.preparePasskeyUserOp'; accountId: string; to: string; valueWei: string }
  | { type: 'smart.submitPasskeyUserOp'; requestId: string; assertion: WebAuthnAssertionJSON }
  | { type: 'smart.sendEcdsaUserOp'; accountId: string; to: string; valueWei: string }
  | { type: 'smart.upgradeCurrentEoa' }
  | { type: 'smart.refreshOps' };

export interface UiRequestMap {
  'wallet.state': WalletState;
  'wallet.createVault': WalletState;
  'wallet.importVault': WalletState;
  'wallet.createAdditional': WalletState;
  'wallet.importAdditional': WalletState;
  'wallet.selectWallet': WalletState;
  'wallet.unlock': WalletState;
  'wallet.lock': WalletState;
  'wallet.backupWord': { word: string };
  'wallet.confirmBackup': WalletState;
  'wallet.startReveal': { sessionId: string; wordCount: number; expiresAt: number };
  'wallet.revealWord': { word: string };
  'wallet.endReveal': { ok: true };
  'wallet.addAccount': WalletState;
  'wallet.renameAccount': WalletState;
  'wallet.selectAccount': WalletState;
  'wallet.selectChain': WalletState;
  'wallet.updateSettings': WalletState;
  'assets.balances': BalancesResponse;
  'tx.prepare': PreparedTx;
  'tx.send': TxRecord;
  'tx.replacementQuote': ReplacementQuote;
  'tx.replace': TxRecord;
  'tx.activity': HistoryResponse;
  'dapp.getPending': DappRequestView;
  'dapp.resolve': { ok: true };
  'smart.state': SmartState;
  'smart.preparePasskey': { requestId: string; options: WebAuthnCreationOptionsJSON };
  'smart.completePasskey': { account: SmartAccountRecord; state: SmartState };
  'smart.preparePasskeyUserOp': { requestId: string; userOpHash: string; options: WebAuthnRequestOptionsJSON; summary: { from: string; to: string; valueWei: string; symbol: string } };
  'smart.submitPasskeyUserOp': { op: SmartOpRecord };
  'smart.sendEcdsaUserOp': { op: SmartOpRecord };
  'smart.upgradeCurrentEoa': { txHash: string; blockNumber: number; finalizedBlock: number; account: SmartAccountRecord; state: SmartState };
  'smart.refreshOps': SmartState;
}

export type UiRequestType = keyof UiRequestMap;
export type UiResponse<T extends UiRequestType = UiRequestType> = ApiResult<UiRequestMap[T]>;

export const UI_CHANNEL = 'qms-ui';
export const EVENT_CHANNEL = 'qms-event';
export const PROVIDER_PORT_NAME = 'qms-provider';

export interface UiEnvelope {
  channel: typeof UI_CHANNEL;
  request: UiRequest;
}

export interface UiEventEnvelope {
  channel: typeof EVENT_CHANNEL;
  event: 'state' | 'pending';
  pendingId?: string;
}

/** Provider -> content script (page request). */
export interface PageRequestMessage {
  channel: 'qms-page';
  direction: 'request';
  id: string;
  method: string;
  params: unknown;
}
export interface PageResponseMessage {
  channel: 'qms-page';
  direction: 'response';
  id: string;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}
export interface PageEventMessage {
  channel: 'qms-page';
  direction: 'event';
  event: string;
  data: unknown;
}
export interface Eip1193Request { method: string; params?: unknown }
export type PageToContent = PageRequestMessage;
export type ContentToPage = PageResponseMessage | PageEventMessage;

/** Provider -> background over the long-lived port. */
export interface ProviderPortRequest {
  type: 'request';
  id: string;
  method: string;
  params?: unknown;
}
export interface ProviderPortResponse {
  type: 'response';
  id: string;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}
export interface ProviderPortEvent {
  type: 'event';
  event: 'accountsChanged' | 'chainChanged' | 'connect' | 'disconnect' | 'message';
  data: unknown;
}
export type ProviderPortOutbound = ProviderPortResponse | ProviderPortEvent;

export const READ_ONLY_PROVIDER_METHODS = [
  'eth_chainId',
  'net_version',
  'eth_blockNumber',
  'eth_call',
  'eth_estimateGas',
  'eth_getBalance',
  'eth_getCode',
  'eth_getStorageAt',
  'eth_getTransactionCount',
  'eth_getTransactionByHash',
  'eth_getTransactionReceipt',
  'eth_getBlockByNumber',
  'eth_getBlockByHash',
  'eth_getLogs',
  'eth_gasPrice',
  'eth_maxPriorityFeePerGas',
  'eth_feeHistory',
  'eth_getProof',
] as const;

export const APPROVAL_PROVIDER_METHODS = [
  'eth_accounts',
  'eth_requestAccounts',
  'eth_sendTransaction',
  'personal_sign',
  'eth_signTypedData_v4',
  'wallet_switchEthereumChain',
] as const;

/** EIP-2255 account permissions used by injected connectors such as ConnectKit/wagmi. */
export const PERMISSION_PROVIDER_METHODS = [
  'wallet_getPermissions',
  'wallet_requestPermissions',
] as const;

export const ALLOWED_PROVIDER_METHODS: ReadonlySet<string> = new Set([
  ...READ_ONLY_PROVIDER_METHODS,
  ...APPROVAL_PROVIDER_METHODS,
  ...PERMISSION_PROVIDER_METHODS,
]);

/** Methods that must never be forwarded from a page to the wallet's internal message handler. */
export const FORBIDDEN_PROVIDER_METHODS = [
  'eth_sign',
  'eth_signTransaction',
  'eth_sendRawTransaction',
  'eth_sendRawTransactionSync',
  'eth_signTypedData',
  'eth_signTypedData_v1',
  'eth_signTypedData_v3',
  'wallet_addEthereumChain',
  'wallet_watchAsset',
  'qms_internal',
] as const;

export function isUiEnvelope(value: unknown): value is UiEnvelope {
  return (
    !!value &&
    typeof value === 'object' &&
    (value as { channel?: unknown }).channel === UI_CHANNEL &&
    typeof (value as { request?: unknown }).request === 'object' &&
    (value as { request?: unknown }).request !== null &&
    typeof (value as { request: { type?: unknown } }).request.type === 'string'
  );
}
