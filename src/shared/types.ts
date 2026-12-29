export type Hex = `0x${string}`;
export type ChainProfile = 'qms-testnet' | 'standard-evm';
export type HistoryProvider = 'blockscout-v2' | 'etherscan-v2';

export interface ChainConfig {
  name: string;
  chain: string;
  rpc: string[];
  features: Array<{ name: string }>;
  faucets: string[];
  nativeCurrency: { name: string; symbol: string; decimals: number };
  infoURL: string;
  shortName: string;
  chainId: number;
  networkId: number;
  slip44: number;
  explorers: Array<{ name: string; url: string; standard: string }>;
  status: string;
  qmsWallet: {
    profile: ChainProfile;
    historyProvider: HistoryProvider;
    historyApi: string;
    gasBufferBps: number;
    largeTransferThreshold: string;
    finality: 'explicit' | 'finalized-tag';
    supportsWithdrawals: boolean;
    testnet: boolean;
    txTypes: string[];
  };
}

export interface ChainPublicInfo {
  chainId: number;
  name: string;
  shortName: string;
  symbol: string;
  decimals: number;
  explorerUrl: string;
  faucetUrl: string | null;
  profile: ChainProfile;
  testnet: boolean;
  supportsWithdrawals: boolean;
  largeTransferThreshold: string;
  gasBufferBps: number;
  rpcHost: string;
}

export interface AccountMeta {
  index: number;
  address: string;
  name: string;
}

export interface StoredSettings {
  locale: 'zh-CN' | 'en-US';
  autoLockMinutes: number;
  selectedChainId: number;
  etherscanApiKey?: string;
  privacyMode?: boolean;
  /** Per-chain custom RPC endpoint overrides, keyed by decimal chain id. May contain a user's dRPC key; never log. */
  rpcOverrides?: Record<string, string>;
  /** ERC-4337 bundler JSON-RPC URL for M3 smart accounts. Treated as sensitive (may carry an API key); never log. */
  bundlerUrl?: string;
}

export interface SmartAccountRecord {
  id: string;
  /** Owning wallet in the multi-wallet collection. Older records without this field belong to the first wallet. */
  walletId?: string;
  chainId: number;
  address: string;
  kind: 'passkey' | 'eoa7702';
  verifier: string;
  verifierData: string;
  label: string;
  salt?: string;
  credentialId?: string;
  rpId?: string;
  eoaIndex?: number;
  createdAt: string;
}

export interface SmartOpRecord {
  userOpHash: string;
  accountId: string;
  sender: string;
  chainId: number;
  to: string;
  valueWei: string;
  status: 'pending' | 'included' | 'finalized' | 'failed';
  txHash?: string;
  blockNumber?: string;
  createdAt: string;
  updatedAt: string;
}

export interface SmartState {
  accounts: SmartAccountRecord[];
  ops: SmartOpRecord[];
  balances: Record<string, string>;
  bundlerUrl: string;
  entryPoint: string;
  chainId: number;
}

/** WebAuthn options with base64url fields, portable across the popup/background message boundary. */
export interface WebAuthnCreationOptionsJSON {
  rp: { name: string; id: string };
  user: { id: string; name: string; displayName: string };
  challenge: string;
  pubKeyCredParams: Array<{ type: 'public-key'; alg: number }>;
  authenticatorSelection: { residentKey: string; userVerification: string };
  attestation: 'none';
  timeout: number;
}

export interface WebAuthnAttestationJSON {
  id: string;
  rawId: string;
  clientDataJSON: string;
  attestationObject: string;
}

export interface WebAuthnRequestOptionsJSON {
  challenge: string;
  rpId: string;
  credentialId: string;
  timeout: number;
}

export interface WebAuthnAssertionJSON {
  id: string;
  rawId: string;
  clientDataJSON: string;
  authenticatorData: string;
  signature: string;
}

export interface SettingsView {
  locale: 'zh-CN' | 'en-US';
  autoLockMinutes: number;
  selectedChainId: number;
  etherscanApiKeySet: boolean;
  privacyMode: boolean;
  rpcOverrides: Record<string, string>;
  bundlerUrl: string;
}

export interface BackupSessionView {
  id: string;
  wordCount: number;
  challengeIndices: number[];
  revealedIndices: number[];
  expiresAt: number;
}

export interface WalletSummary {
  id: string;
  name: string;
  address: string | null;
  active: boolean;
  backupConfirmed: boolean;
}

export interface WalletState {
  initialized: boolean;
  locked: boolean;
  backupConfirmed: boolean;
  backupSession: BackupSessionView | null;
  activeWalletId: string | null;
  wallets: WalletSummary[];
  accounts: AccountMeta[];
  selectedIndex: number;
  selectedAddress: string | null;
  chains: ChainPublicInfo[];
  selectedChainId: number;
  settings: SettingsView;
}

export type WarningCode =
  | 'NEW_ADDRESS'
  | 'LARGE_TRANSFER'
  | 'CONTRACT_CALL'
  | 'UNKNOWN_CALLDATA'
  | 'PENDING_RESERVED'
  | 'FEE_HEADROOM_LOW'
  | 'DOMAIN_PUNYCODE'
  | 'DOMAIN_MIXED_SCRIPT'
  | 'DOMAIN_LOOKALIKE'
  | 'DOMAIN_INSECURE'
  | 'DOMAIN_IP'
  | 'SIGN_LOOKS_LIKE_TRANSACTION'
  | 'TYPED_DATA_NO_DOMAIN';

export type WarningSeverity = 'info' | 'warn' | 'danger';

export interface WarningItem {
  code: WarningCode;
  severity: WarningSeverity;
  params?: Record<string, string>;
}

export interface PhishingResult {
  origin: string;
  host: string;
  displayHost: string;
  skeleton: string;
  level: 'ok' | 'warn' | 'block';
  warnings: WarningItem[];
}

export interface FeeQuote {
  latestBlockNumber: string;
  baseFeePerGas: string;
  nextBaseFeePerGas: string;
  maxPriorityFeePerGas: string;
  maxFeePerGas: string;
  recommendedMaxFeePerGas: string;
  gasBufferBps: number;
  policy: string;
}

export interface PreparedTx {
  chainId: number;
  from: string;
  to: string;
  valueWei: string;
  data: Hex;
  estimatedGas: string;
  gasLimit: string;
  baseFeePerGas: string;
  nextBaseFeePerGas: string;
  maxPriorityFeePerGas: string;
  maxFeePerGas: string;
  recommendedMaxFeePerGas: string;
  maxFeeWei: string;
  maxTotalCostWei: string;
  estimatedFeeWei: string;
  pendingReservedWei: string;
  balanceWei: string;
  gasBufferBps: number;
  warnings: WarningItem[];
  summary: {
    kind: 'native_transfer' | 'contract_call';
    assetSymbol: string;
    amount: string;
    functionName?: string;
  };
}

export type ReplacementMode = 'speedup' | 'cancel';

export interface ReplacementQuote extends PreparedTx {
  mode: ReplacementMode;
  replacesHash: string;
  nonce: number;
  oldMaxFeePerGas: string;
  oldMaxPriorityFeePerGas: string;
  minMaxFeePerGas: string;
  minMaxPriorityFeePerGas: string;
}

export type TxStatus = 'pending' | 'included' | 'finalized' | 'reverted' | 'dropped' | 'replaced' | 'cancelled';

export interface TxRecord {
  id: string;
  chainId: number;
  from: string;
  to: string | null;
  valueWei: string;
  data: Hex;
  nonce: number;
  type: number;
  gasLimit: string;
  maxFeePerGas: string;
  maxPriorityFeePerGas: string;
  hash: string | null;
  blockNumber: string | null;
  blockHash: string | null;
  status: TxStatus;
  source: 'wallet' | 'dapp' | 'history' | 'withdrawal';
  origin?: string;
  createdAt: string;
  updatedAt: string;
  gasUsed?: string;
  effectiveGasPrice?: string;
  feeWei?: string;
  method?: string;
  replaces?: string;
  replacedBy?: string;
}

export interface HistoryResponse {
  items: TxRecord[];
  history: {
    status: 'ok' | 'degraded' | 'local-only';
    provider: string;
    message?: string;
  };
  finalizedBlock: string | null;
}

export type DappRequestKind = 'connect' | 'sendTransaction' | 'personal_sign' | 'typed_data' | 'switch_chain';

export interface DappRequestView {
  id: string;
  origin: string;
  host: string;
  phishing: PhishingResult;
  chainId: number;
  chainName: string;
  kind: DappRequestKind;
  method: string;
  params: unknown;
  summary: string;
  warnings: WarningItem[];
  preparedTx?: PreparedTx;
  signMessage?: { address: string; text: string; raw: `0x${string}` };
  typedData?: unknown;
  targetChainId?: number;
  targetChainName?: string;
  createdAt: string;
  expiresAt: number;
}

export interface BalanceItem {
  chainId: number;
  symbol: string;
  balanceWei: string;
}

export interface BalancesResponse {
  address: string;
  items: BalanceItem[];
  errors: Array<{ chainId: number; message: string }>;
}

export interface ProviderRpcErrorShape {
  code: number;
  message: string;
  data?: unknown;
}

export type ApiResult<T> = { ok: true; result: T } | { ok: false; error: { code: string; message: string; data?: unknown } };
