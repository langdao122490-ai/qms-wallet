import {
  decodeErrorResult,
  decodeFunctionData,
  formatEther,
  getAddress,
  isAddress,
  parseAbi,
  zeroAddress,
  type Hex,
} from 'viem';
import {
  applyGasBuffer,
  classifyReceiptFinality,
  computeDefaultFees,
  maxTransactionCost,
  validateFeeOverrides,
  type FinalityStatus,
} from '../../packages/sdk/src/index';
import type { ChainConfig, FeeQuote, Hex as AppHex, PreparedTx, ReplacementMode, ReplacementQuote, TxRecord, WarningItem } from '../shared/types';
import { AppError, errorToJSON } from '../shared/errors';
import { formatAssetAmount } from '../shared/format';
import type { Keyring } from './keyring';
import { hexToBigInt, JsonRpcError, rpc, rpcErrorMessage, toQuantity } from './rpc';
import type { TxOverrides } from '../shared/protocol';

const ERROR_ABI = parseAbi(['error Error(string)', 'error Panic(uint256)']);
const KNOWN_CALLS_ABI = parseAbi([
  'function transfer(address to, uint256 amount)',
  'function approve(address spender, uint256 amount)',
  'function transferFrom(address from, address to, uint256 amount)',
  'function setApprovalForAll(address operator, bool approved)',
]);

interface RpcBlock {
  number: string;
  hash: string;
  baseFeePerGas?: string;
  gasUsed: string;
  gasLimit: string;
  timestamp: string;
}

interface RpcReceipt {
  transactionHash: Hex;
  blockNumber: string;
  blockHash: string;
  status: string;
  gasUsed: string;
  effectiveGasPrice?: string;
  logs?: unknown[];
}

export interface FeeComputation {
  latestBlockNumber: bigint;
  baseFeePerGas: bigint;
  nextBaseFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  maxFeePerGas: bigint;
  recommendedMaxFeePerGas: bigint;
  warnings: WarningItem[];
  policy: string;
}

function rpcUrl(chain: ChainConfig): string {
  const url = chain.rpc[0];
  if (!url) throw new AppError('CHAIN_MISCONFIGURED', 'No RPC URL configured');
  return url;
}

async function fetchPriorityFee(chain: ChainConfig): Promise<bigint> {
  try {
    const p = hexToBigInt(await rpc<string>(rpcUrl(chain), 'eth_maxPriorityFeePerGas', []));
    if (p > 0n) return p;
  } catch {
    /* fall through to feeHistory */
  }
  try {
    const history = await rpc<{ reward?: string[][] }>(rpcUrl(chain), 'eth_feeHistory', ['0x1', 'latest', [50]]);
    const value = history.reward?.[0]?.[0];
    if (value) {
      const p = hexToBigInt(value);
      if (p > 0n) return p;
    }
  } catch {
    /* fall through to floor */
  }
  return 1_000_000_000n;
}

export function parseOptionalBigInt(value: string | undefined, field: string): bigint | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || !/^\d+$/.test(value)) throw new AppError('INVALID_FEE_OVERRIDE', `${field} must be a non-negative integer string`);
  try {
    return BigInt(value);
  } catch {
    throw new AppError('INVALID_FEE_OVERRIDE', `${field} is not a valid integer`);
  }
}

export async function computeFees(
  chain: ChainConfig,
  overrides: Pick<TxOverrides, 'maxFeePerGas' | 'maxPriorityFeePerGas'> = {},
): Promise<FeeComputation> {
  const url = rpcUrl(chain);
  const latest = await rpc<RpcBlock>(url, 'eth_getBlockByNumber', ['latest', false]);
  if (!latest?.baseFeePerGas) throw new AppError('FEE_UNAVAILABLE', 'Latest block does not expose an EIP-1559 base fee');
  const baseFeePerGas = hexToBigInt(latest.baseFeePerGas);
  const prioritySuggestion = await fetchPriorityFee(chain);
  const math = computeDefaultFees({
    profile: chain.qmsWallet.profile,
    parent: {
      baseFeePerGas,
      gasUsed: hexToBigInt(latest.gasUsed),
      gasLimit: hexToBigInt(latest.gasLimit),
    },
    priorityFeePerGas: prioritySuggestion,
  });
  const maxPriorityFeePerGas = parseOptionalBigInt(overrides.maxPriorityFeePerGas, 'maxPriorityFeePerGas') ?? math.maxPriorityFeePerGas;
  const maxFeePerGas = parseOptionalBigInt(overrides.maxFeePerGas, 'maxFeePerGas') ?? math.recommendedMaxFeePerGas;
  const check = validateFeeOverrides({
    nextBaseFeePerGas: math.nextBaseFeePerGas,
    recommendedMaxFeePerGas: math.recommendedMaxFeePerGas,
    maxPriorityFeePerGas,
    maxFeePerGas,
  });
  if (!check.ok) {
    const code = check.code ?? 'INVALID_FEE_OVERRIDE';
    throw new AppError(code, 'Fee settings are below the minimum required by the next block base fee', {
      nextBaseFeePerGas: math.nextBaseFeePerGas.toString(),
      recommendedMaxFeePerGas: math.recommendedMaxFeePerGas.toString(),
    });
  }
  const warnings: WarningItem[] = check.warnings.map(() => ({ code: 'FEE_HEADROOM_LOW', severity: 'warn' }));
  return {
    latestBlockNumber: hexToBigInt(latest.number),
    baseFeePerGas,
    nextBaseFeePerGas: math.nextBaseFeePerGas,
    maxPriorityFeePerGas,
    maxFeePerGas,
    recommendedMaxFeePerGas: math.recommendedMaxFeePerGas,
    warnings,
    policy: chain.qmsWallet.profile === 'qms-testnet' ? 'qms-2x-next-base-plus-priority' : 'evm-2x-next-base-plus-priority',
  };
}

function friendlyEstimateError(error: unknown): string {
  const message = rpcErrorMessage(error);
  if (error instanceof JsonRpcError && typeof error.data === 'string' && error.data.startsWith('0x') && error.data.length >= 10) {
    try {
      const decoded = decodeErrorResult({ abi: ERROR_ABI, data: error.data as Hex });
      if (decoded.errorName === 'Error') return `execution reverted: ${String((decoded.args as readonly unknown[])[0] ?? '')}`;
      if (decoded.errorName === 'Panic') return `execution reverted (panic code 0x${BigInt((decoded.args as readonly unknown[])[0] as bigint).toString(16)})`;
    } catch {
      /* keep raw message */
    }
  }
  return message;
}

export function describeCalldata(data: AppHex): { known: boolean; name?: string; summary?: string } {
  if (!data || data === '0x') return { known: true };
  try {
    const decoded = decodeFunctionData({ abi: KNOWN_CALLS_ABI, data });
    const args = decoded.args as readonly unknown[];
    switch (decoded.functionName) {
      case 'transfer':
        return { known: true, name: 'transfer', summary: `transfer(${String(args[0])}, ${String(args[1])})` };
      case 'approve':
        return { known: true, name: 'approve', summary: `approve(${String(args[0])}, ${String(args[1])})` };
      case 'transferFrom':
        return { known: true, name: 'transferFrom', summary: `transferFrom(${String(args[0])}, ${String(args[1])}, ${String(args[2])})` };
      case 'setApprovalForAll':
        return { known: true, name: 'setApprovalForAll', summary: `setApprovalForAll(${String(args[0])}, ${String(args[1])})` };
      default:
        break;
    }
  } catch {
    /* unknown selector or malformed args */
  }
  return { known: false };
}

export async function prepareTransaction(params: {
  chain: ChainConfig;
  from: string;
  to: string;
  valueWei: string;
  data?: AppHex;
  overrides?: TxOverrides;
  existingTxs: TxRecord[];
}): Promise<PreparedTx> {
  const { chain, existingTxs } = params;
  const url = rpcUrl(chain);
  if (!isAddress(params.from) || !isAddress(params.to)) throw new AppError('INVALID_ADDRESS', 'Invalid sender or recipient address');
  const from = getAddress(params.from);
  const to = getAddress(params.to);
  if (!/^\d+$/.test(params.valueWei)) throw new AppError('INVALID_AMOUNT', 'Amount must be a non-negative integer in wei');
  const valueWei = BigInt(params.valueWei);
  if (valueWei < 0n) throw new AppError('INVALID_AMOUNT', 'Amount must not be negative');
  const data = (params.data ?? '0x') as AppHex;
  if (!/^0x([0-9a-fA-F]{2})*$/.test(data)) throw new AppError('INVALID_DATA', 'Transaction data must be hex');
  const overrides = params.overrides ?? {};

  // 1. Simulate + estimate against current state. Any failure blocks sending.
  let estimatedGas: bigint;
  try {
    const estimate = await rpc<string>(url, 'eth_estimateGas', [
      { from, to, value: toQuantity(valueWei), data },
      'latest',
    ]);
    estimatedGas = hexToBigInt(estimate);
  } catch (error) {
    throw new AppError('ESTIMATION_FAILED', `Transaction simulation failed: ${friendlyEstimateError(error)}`);
  }
  if (estimatedGas <= 0n) throw new AppError('ESTIMATION_FAILED', 'Node returned a zero gas estimate');
  const bufferedGas = applyGasBuffer(estimatedGas, chain.qmsWallet.gasBufferBps);
  let gasLimit = bufferedGas;
  const userGas = parseOptionalBigInt(overrides.gasLimit, 'gasLimit');
  if (userGas !== undefined) {
    if (userGas < bufferedGas) {
      throw new AppError('GAS_LIMIT_TOO_LOW', 'Custom gas limit must be at least the estimated gas plus the 20% safety buffer', {
        bufferedGas: bufferedGas.toString(),
        estimatedGas: estimatedGas.toString(),
      });
    }
    gasLimit = userGas;
  }

  // 2. EIP-1559 fees: maxFee = 2 * nextBaseFee + priority (user can raise; lower values are validated/warned).
  const fees = await computeFees(chain, overrides);

  // 3. Balance check includes this transaction and all local non-finalized outgoing transactions.
  const balance = hexToBigInt(await rpc<string>(url, 'eth_getBalance', [from, 'latest']));
  const pendingReserved = existingTxs
    .filter((t) => t.chainId === chain.chainId && t.from.toLowerCase() === from.toLowerCase() && (t.status === 'pending' || t.status === 'included'))
    .reduce((sum, t) => sum + maxTransactionCost(BigInt(t.gasLimit), BigInt(t.maxFeePerGas), BigInt(t.valueWei)), 0n);
  const txCost = maxTransactionCost(gasLimit, fees.maxFeePerGas, valueWei);
  const required = txCost + pendingReserved;
  if (balance < required) {
    throw new AppError(
      'INSUFFICIENT_FUNDS',
      `Insufficient ${chain.nativeCurrency.symbol}: need ${formatEther(required)} (including pending), have ${formatEther(balance)}`,
      { requiredWei: required.toString(), balanceWei: balance.toString(), pendingReservedWei: pendingReserved.toString() },
    );
  }

  // 4. Human warnings.
  const warnings: WarningItem[] = [...fees.warnings];
  const isContractCall = data !== '0x';
  if (isContractCall) {
    const decoded = describeCalldata(data);
    warnings.push({ code: 'CONTRACT_CALL', severity: 'warn', params: { to } });
    if (!decoded.known) warnings.push({ code: 'UNKNOWN_CALLDATA', severity: 'warn' });
  }
  if (valueWei >= BigInt(chain.qmsWallet.largeTransferThreshold)) {
    warnings.push({ code: 'LARGE_TRANSFER', severity: 'warn', params: { amount: formatAssetAmount(valueWei, 8), symbol: chain.nativeCurrency.symbol } });
  }
  if (to.toLowerCase() !== from.toLowerCase()) {
    const knownLocally = existingTxs.some(
      (t) => t.chainId === chain.chainId && (t.to?.toLowerCase() === to.toLowerCase() || t.from.toLowerCase() === to.toLowerCase()),
    );
    if (!knownLocally) {
      try {
        const [nonce, code] = await Promise.all([
          rpc<string>(url, 'eth_getTransactionCount', [to, 'latest']),
          rpc<string>(url, 'eth_getCode', [to, 'latest']),
        ]);
        if (hexToBigInt(nonce) === 0n && code === '0x') warnings.push({ code: 'NEW_ADDRESS', severity: 'warn', params: { to } });
      } catch {
        // If the node cannot answer, stay conservative and warn.
        warnings.push({ code: 'NEW_ADDRESS', severity: 'warn', params: { to } });
      }
    }
  }
  if (pendingReserved > 0n) warnings.push({ code: 'PENDING_RESERVED', severity: 'info', params: { amount: formatEther(pendingReserved) } });

  const calldataInfo = describeCalldata(data);
  return {
    chainId: chain.chainId,
    from,
    to,
    valueWei: valueWei.toString(),
    data,
    estimatedGas: estimatedGas.toString(),
    gasLimit: gasLimit.toString(),
    baseFeePerGas: fees.baseFeePerGas.toString(),
    nextBaseFeePerGas: fees.nextBaseFeePerGas.toString(),
    maxPriorityFeePerGas: fees.maxPriorityFeePerGas.toString(),
    maxFeePerGas: fees.maxFeePerGas.toString(),
    recommendedMaxFeePerGas: fees.recommendedMaxFeePerGas.toString(),
    maxFeeWei: (gasLimit * fees.maxFeePerGas).toString(),
    maxTotalCostWei: txCost.toString(),
    estimatedFeeWei: (gasLimit * (fees.nextBaseFeePerGas + fees.maxPriorityFeePerGas)).toString(),
    pendingReservedWei: pendingReserved.toString(),
    balanceWei: balance.toString(),
    gasBufferBps: chain.qmsWallet.gasBufferBps,
    warnings,
    summary: {
      kind: isContractCall ? 'contract_call' : 'native_transfer',
      assetSymbol: chain.nativeCurrency.symbol,
      amount: formatAssetAmount(valueWei, 8),
      ...(calldataInfo.name ? { functionName: calldataInfo.name } : {}),
    },
  };
}

/** @internal exported for unit tests */
export function bumpReplacementFee(oldValue: bigint, bumpBps = 1000): bigint {
  // Ceiling of oldValue * (1 + bumpBps/10000); default 1000 bps = +10%.
  return (oldValue * (10000n + BigInt(bumpBps)) + 9999n) / 10000n;
}

export async function prepareReplacement(params: {
  chain: ChainConfig;
  original: TxRecord;
  mode: ReplacementMode;
  overrides?: TxOverrides;
  existingTxs: TxRecord[];
}): Promise<ReplacementQuote> {
  const { chain, original, mode, existingTxs } = params;
  if (original.chainId !== chain.chainId) throw new AppError('REPLACEMENT_NOT_ALLOWED', 'Transaction is on a different chain');
  if (!original.hash) throw new AppError('REPLACEMENT_NOT_ALLOWED', 'Transaction has not been broadcast');
  if (original.status !== 'pending') throw new AppError('REPLACEMENT_NOT_ALLOWED', 'Only pending transactions can be replaced or cancelled');
  if (original.source === 'history' || original.source === 'withdrawal') throw new AppError('REPLACEMENT_NOT_ALLOWED', 'External transactions cannot be replaced');
  if (mode === 'speedup' && !original.to) throw new AppError('REPLACEMENT_NOT_ALLOWED', 'Cannot speed up a contract-creation transaction');
  const oldMaxFee = BigInt(original.maxFeePerGas);
  const oldPriority = BigInt(original.maxPriorityFeePerGas);
  const minMaxFee = bumpReplacementFee(oldMaxFee);
  const minPriority = bumpReplacementFee(oldPriority);
  const net = await computeFees(chain, {});
  const defaultPriority = net.maxPriorityFeePerGas > minPriority ? net.maxPriorityFeePerGas : minPriority;
  let priority = defaultPriority;
  let maxFee = 2n * net.nextBaseFeePerGas + priority;
  const defaultMaxFeeFloor = minMaxFee > maxFee ? minMaxFee : maxFee;
  maxFee = defaultMaxFeeFloor;
  const parsedPriority = parseOptionalBigInt(params.overrides?.maxPriorityFeePerGas, 'maxPriorityFeePerGas');
  const parsedMaxFee = parseOptionalBigInt(params.overrides?.maxFeePerGas, 'maxFeePerGas');
  if (parsedPriority !== undefined) priority = parsedPriority;
  if (parsedMaxFee !== undefined) maxFee = parsedMaxFee;
  if (priority < minPriority || maxFee < minMaxFee) {
    throw new AppError('REPLACEMENT_FEE_TOO_LOW', 'Replacement fees must be at least 10% higher than the pending transaction', {
      minMaxFeePerGas: minMaxFee.toString(),
      minMaxPriorityFeePerGas: minPriority.toString(),
    });
  }
  if (mode === 'speedup' && maxFee < 2n * net.nextBaseFeePerGas + priority) {
    throw new AppError('FEE_HEADROOM_LOW', 'Replacement max fee must cover 2x the next base fee plus priority');
  }
  const overrides: TxOverrides = {
    maxFeePerGas: maxFee.toString(),
    maxPriorityFeePerGas: priority.toString(),
    ...(params.overrides?.gasLimit ? { gasLimit: params.overrides.gasLimit } : {}),
  };
  const withoutOriginal = existingTxs.filter((t) => t.id !== original.id);
  const target = mode === 'cancel'
    ? { to: original.from, valueWei: '0', data: '0x' as AppHex }
    : { to: original.to as string, valueWei: original.valueWei, data: original.data };
  const prepared = await prepareTransaction({
    chain,
    from: original.from,
    to: target.to,
    valueWei: target.valueWei,
    data: target.data,
    overrides,
    existingTxs: withoutOriginal,
  });
  if (BigInt(prepared.maxFeePerGas) < minMaxFee || BigInt(prepared.maxPriorityFeePerGas) < minPriority) {
    throw new AppError('REPLACEMENT_FEE_TOO_LOW', 'Replacement fees must be at least 10% higher than the pending transaction', {
      minMaxFeePerGas: minMaxFee.toString(),
      minMaxPriorityFeePerGas: minPriority.toString(),
    });
  }
  return {
    ...prepared,
    mode,
    replacesHash: original.hash,
    nonce: original.nonce,
    oldMaxFeePerGas: oldMaxFee.toString(),
    oldMaxPriorityFeePerGas: oldPriority.toString(),
    minMaxFeePerGas: minMaxFee.toString(),
    minMaxPriorityFeePerGas: minPriority.toString(),
  };
}

export async function replaceTransaction(params: {
  chain: ChainConfig;
  keyring: Keyring;
  accountIndex: number;
  original: TxRecord;
  mode: ReplacementMode;
  overrides?: TxOverrides;
  existingTxs: TxRecord[];
  setTxs: (txs: TxRecord[]) => Promise<void>;
}): Promise<TxRecord> {
  const { chain, original, mode, existingTxs } = params;
  const quote = await prepareReplacement({ chain, original, mode, overrides: params.overrides, existingTxs });
  let hash: Hex;
  try {
    const raw = await params.keyring.signTransaction(params.accountIndex, {
      type: 'eip1559',
      chainId: chain.chainId,
      nonce: quote.nonce,
      maxFeePerGas: BigInt(quote.maxFeePerGas),
      maxPriorityFeePerGas: BigInt(quote.maxPriorityFeePerGas),
      gas: BigInt(quote.gasLimit),
      to: quote.to,
      value: BigInt(quote.valueWei),
      data: quote.data,
    });
    hash = await rpc<Hex>(rpcUrl(chain), 'eth_sendRawTransaction', [raw]);
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw mapBroadcastError(error);
  }
  const now = new Date().toISOString();
  const record: TxRecord = {
    id: `${chain.chainId}:${hash}`,
    chainId: chain.chainId,
    from: quote.from,
    to: quote.to,
    valueWei: quote.valueWei,
    data: quote.data,
    nonce: quote.nonce,
    type: 2,
    gasLimit: quote.gasLimit,
    maxFeePerGas: quote.maxFeePerGas,
    maxPriorityFeePerGas: quote.maxPriorityFeePerGas,
    hash,
    blockNumber: null,
    blockHash: null,
    status: 'pending',
    source: original.source === 'dapp' ? 'dapp' : 'wallet',
    ...(original.origin ? { origin: original.origin } : {}),
    replaces: original.hash ?? undefined,
    createdAt: now,
    updatedAt: now,
  };
  const updated = existingTxs.map((t) =>
    t.id === original.id
      ? { ...t, status: (mode === 'cancel' ? 'cancelled' : 'replaced') as TxRecord['status'], replacedBy: hash, updatedAt: now }
      : t,
  );
  await params.setTxs([record, ...updated]);
  return record;
}

export async function nextNonce(chain: ChainConfig, from: string, txs: TxRecord[]): Promise<number> {
  const url = rpcUrl(chain);
  const [latestHex, pendingHex] = await Promise.all([
    rpc<string>(url, 'eth_getTransactionCount', [from, 'latest']),
    rpc<string>(url, 'eth_getTransactionCount', [from, 'pending']),
  ]);
  let nonce = Math.max(Number(hexToBigInt(latestHex)), Number(hexToBigInt(pendingHex)));
  const localActive = txs.filter(
    (t) => t.chainId === chain.chainId && t.from.toLowerCase() === from.toLowerCase() && (t.status === 'pending' || t.status === 'included'),
  );
  for (const t of localActive) nonce = Math.max(nonce, t.nonce + 1);
  return nonce;
}

export function mapBroadcastError(error: unknown): AppError {
  const message = rpcErrorMessage(error);
  const lower = message.toLowerCase();
  if (lower.includes('nonce too low') || lower.includes('nonce is too low')) return new AppError('NONCE_CONFLICT', `Nonce conflict: ${message}`);
  if (lower.includes('insufficient funds')) return new AppError('INSUFFICIENT_FUNDS', `Insufficient funds: ${message}`);
  if (lower.includes('replacement transaction underpriced') || lower.includes('replacement underpriced')) {
    return new AppError('REPLACEMENT_UNDERPRICED', `Replacement transaction is underpriced: ${message}`);
  }
  if (lower.includes('intrinsic gas too low')) return new AppError('GAS_LIMIT_TOO_LOW', `Gas limit too low: ${message}`);
  return new AppError('BROADCAST_FAILED', `Broadcast failed: ${message}`);
}

export async function signAndBroadcast(params: {
  chain: ChainConfig;
  keyring: Keyring;
  accountIndex: number;
  from: string;
  to: string;
  valueWei: string;
  data?: AppHex;
  overrides?: TxOverrides;
  existingTxs: TxRecord[];
  setTxs: (txs: TxRecord[]) => Promise<void>;
  source: TxRecord['source'];
  origin?: string;
}): Promise<TxRecord> {
  const { chain, keyring, accountIndex, existingTxs } = params;
  const prepared = await prepareTransaction({
    chain,
    from: params.from,
    to: params.to,
    valueWei: params.valueWei,
    data: params.data,
    overrides: params.overrides,
    existingTxs,
  });
  const nonce = await nextNonce(chain, prepared.from, existingTxs);
  const raw = await keyring.signTransaction(accountIndex, {
    type: 'eip1559',
    chainId: chain.chainId,
    nonce,
    maxFeePerGas: BigInt(prepared.maxFeePerGas),
    maxPriorityFeePerGas: BigInt(prepared.maxPriorityFeePerGas),
    gas: BigInt(prepared.gasLimit),
    to: prepared.to,
    value: BigInt(prepared.valueWei),
    data: prepared.data,
  });
  let hash: Hex;
  try {
    hash = await rpc<Hex>(rpcUrl(chain), 'eth_sendRawTransaction', [raw]);
  } catch (error) {
    throw mapBroadcastError(error);
  }
  const now = new Date().toISOString();
  const record: TxRecord = {
    id: `${chain.chainId}:${hash}`,
    chainId: chain.chainId,
    from: prepared.from,
    to: prepared.to,
    valueWei: prepared.valueWei,
    data: prepared.data,
    nonce,
    type: 2,
    gasLimit: prepared.gasLimit,
    maxFeePerGas: prepared.maxFeePerGas,
    maxPriorityFeePerGas: prepared.maxPriorityFeePerGas,
    hash,
    blockNumber: null,
    blockHash: null,
    status: 'pending',
    source: params.source,
    ...(params.origin ? { origin: params.origin } : {}),
    createdAt: now,
    updatedAt: now,
  };
  await params.setTxs([record, ...existingTxs]);
  return record;
}

interface ActiveChainState {
  finalizedBlock: bigint | null;
  latestNonces: Map<string, bigint>;
}

async function activeState(chain: ChainConfig, txs: TxRecord[]): Promise<ActiveChainState> {
  const url = rpcUrl(chain);
  let finalizedBlock: bigint | null = null;
  try {
    const fin = await rpc<RpcBlock | null>(url, 'eth_getBlockByNumber', ['finalized', false]);
    finalizedBlock = fin ? hexToBigInt(fin.number) : null;
  } catch {
    finalizedBlock = null;
  }
  const latestNonces = new Map<string, bigint>();
  for (const from of new Set(txs.filter((t) => t.chainId === chain.chainId).map((t) => t.from.toLowerCase()))) {
    try {
      latestNonces.set(from, hexToBigInt(await rpc<string>(url, 'eth_getTransactionCount', [from, 'latest'])));
    } catch {
      /* keep unknown */
    }
  }
  return { finalizedBlock, latestNonces };
}

/** Poll pending/included local transactions. Returns the updated list and whether anything changed. */
export async function refreshTransactions(chain: ChainConfig, txs: TxRecord[]): Promise<{ txs: TxRecord[]; changed: boolean }> {
  const activeIndexes = txs.map((t, i) => ({ t, i })).filter(({ t }) => t.chainId === chain.chainId && (t.status === 'pending' || t.status === 'included'));
  if (activeIndexes.length === 0) return { txs, changed: false };
  const state = await activeState(chain, activeIndexes.map((x) => x.t));
  const url = rpcUrl(chain);
  let changed = false;
  const now = new Date().toISOString();
  const next = txs.map((t) => ({ ...t }));
  for (const { t, i } of activeIndexes) {
    if (!t.hash) continue;
    const rec = next[i] as TxRecord;
    let receipt: RpcReceipt | null = null;
    try {
      receipt = await rpc<RpcReceipt | null>(url, 'eth_getTransactionReceipt', [t.hash]);
    } catch {
      continue;
    }
    if (receipt) {
      const status: FinalityStatus = classifyReceiptFinality({
        receiptBlockNumber: hexToBigInt(receipt.blockNumber),
        receiptStatus: receipt.status === '0x1' ? 'success' : 'reverted',
        finalizedBlockNumber: state.finalizedBlock,
      });
      const gasUsed = hexToBigInt(receipt.gasUsed);
      const effectiveGasPrice = receipt.effectiveGasPrice ? hexToBigInt(receipt.effectiveGasPrice) : undefined;
      const patch: Partial<TxRecord> = {
        status,
        blockNumber: hexToBigInt(receipt.blockNumber).toString(),
        blockHash: receipt.blockHash,
        gasUsed: gasUsed.toString(),
        ...(effectiveGasPrice !== undefined ? { effectiveGasPrice: effectiveGasPrice.toString(), feeWei: (gasUsed * effectiveGasPrice).toString() } : {}),
        updatedAt: now,
      };
      if (rec.status !== patch.status || rec.blockNumber !== patch.blockNumber || rec.gasUsed !== patch.gasUsed) {
        Object.assign(rec, patch);
        changed = true;
      }
    } else if (t.status === 'pending') {
      const latestNonce = state.latestNonces.get(t.from.toLowerCase());
      if (latestNonce !== undefined && latestNonce > BigInt(t.nonce)) {
        rec.status = 'dropped';
        rec.updatedAt = now;
        changed = true;
      }
    } else if (t.status === 'included') {
      // Receipt disappeared before finality (reorg): fall back to pending and keep polling.
      rec.status = 'pending';
      rec.blockNumber = null;
      rec.blockHash = null;
      rec.updatedAt = now;
      changed = true;
    }
  }
  return { txs: next, changed };
}

export function normalizeTxRecord(raw: Partial<TxRecord>): TxRecord | null {
  if (!raw || typeof raw.hash !== 'string' || typeof raw.chainId !== 'number') return null;
  if (!raw.from || !raw.status) return null;
  return raw as TxRecord;
}

export function errorJson(error: unknown): { code: string; message: string; data?: unknown } {
  return errorToJSON(error);
}

export const TX_SERVICE_CONSTANTS = {
  nativeAddress: zeroAddress,
} as const;
