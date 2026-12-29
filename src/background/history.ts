import type { ChainConfig, Hex, HistoryResponse, StoredSettings, TxRecord, TxStatus } from '../shared/types';
import { hexToBigInt, rpc } from './rpc';
import { refreshTransactions } from './tx-service';

interface ExplorerResult {
  ok: boolean;
  data: unknown;
  error?: string;
}

async function fetchJson(url: string, timeoutMs = 20_000): Promise<{ ok: boolean; status: number; body: unknown; error?: string }> {
  try {
    const res = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
    const text = await res.text();
    if (!res.ok) return { ok: false, status: res.status, body: null, error: `HTTP ${res.status}` };
    if (text.trim() === '') return { ok: true, status: res.status, body: null };
    try {
      return { ok: true, status: res.status, body: JSON.parse(text) as unknown };
    } catch {
      return { ok: false, status: res.status, body: null, error: 'non-JSON response' };
    }
  } catch (error) {
    return { ok: false, status: 0, body: null, error: error instanceof Error ? error.message : String(error) };
  }
}

function statusFromBlock(blockNumber: number | null, success: boolean, finalizedBlock: bigint | null): TxStatus {
  if (blockNumber === null) return 'pending';
  if (!success) return 'reverted';
  if (finalizedBlock !== null && BigInt(blockNumber) <= finalizedBlock) return 'finalized';
  return 'included';
}

function timestampIso(value: unknown): string {
  if (typeof value === 'string' && value) {
    const asNumber = Number(value);
    if (Number.isFinite(asNumber) && /^\d+(\.\d+)?$/.test(value)) {
      // Blockscout uses ISO strings; Etherscan uses unix seconds.
      return new Date(asNumber > 1e12 ? asNumber : asNumber * 1000).toISOString();
    }
    const d = new Date(value);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  return new Date(0).toISOString();
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function stringValue(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function numberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function toHistoryTx(params: {
  chain: ChainConfig;
  address: string;
  hash: string;
  from: string | null;
  to: string | null;
  valueWei: string;
  data: Hex;
  blockNumber: number | null;
  timestamp: string;
  success: boolean;
  method?: string;
  nonce?: number | null;
  type?: number;
  gasLimit?: string | null;
  gasUsed?: string | null;
  effectiveGasPrice?: string | null;
  feeWei?: string | null;
  finalizedBlock: bigint | null;
  explorerFinality?: string | null;
}): TxRecord {
  let status = statusFromBlock(params.blockNumber, params.success, params.finalizedBlock);
  if (status === 'included' && params.explorerFinality === 'finalized') status = 'finalized';
  return {
    id: `${params.chain.chainId}:${params.hash}`,
    chainId: params.chain.chainId,
    from: params.from ?? '0x0000000000000000000000000000000000000000',
    to: params.to,
    valueWei: params.valueWei || '0',
    data: params.data || '0x',
    nonce: params.nonce ?? 0,
    type: params.type ?? 2,
    gasLimit: params.gasLimit ?? '0',
    maxFeePerGas: '0',
    maxPriorityFeePerGas: '0',
    hash: params.hash,
    blockNumber: params.blockNumber === null ? null : String(params.blockNumber),
    blockHash: null,
    status,
    source: 'history',
    createdAt: params.timestamp,
    updatedAt: params.timestamp,
    ...(params.method ? { method: params.method } : {}),
    ...(params.gasUsed ? { gasUsed: params.gasUsed } : {}),
    ...(params.effectiveGasPrice ? { effectiveGasPrice: params.effectiveGasPrice } : {}),
    ...(params.feeWei ? { feeWei: params.feeWei } : {}),
  };
}

async function fetchBlockscoutTxs(chain: ChainConfig, address: string, finalizedBlock: bigint | null): Promise<ExplorerResult> {
  const base = chain.qmsWallet.historyApi.replace(/\/$/, '');
  const res = await fetchJson(`${base}/addresses/${address}/transactions`);
  if (!res.ok) return { ok: false, data: [], error: res.error };
  const body = res.body === null ? { items: [] } : asRecord(res.body);
  const items = Array.isArray(body.items) ? body.items : [];
  const txs = items.map((raw) => {
    const item = asRecord(raw);
    const blockNumber = numberOrNull(item.block_number);
    const from = asRecord(item.from).hash;
    const to = asRecord(item.to).hash ?? asRecord(item.created_contract).hash ?? null;
    const fee = asRecord(item.fee).value;
    const result = stringValue(item.result);
    const success = blockNumber === null ? true : result !== 'error' && stringValue(item.status, 'ok') !== 'error';
    return toHistoryTx({
      chain,
      address,
      hash: stringValue(item.hash),
      from: typeof from === 'string' ? from : null,
      to: typeof to === 'string' ? to : null,
      valueWei: stringValue(item.value, '0'),
      data: (stringValue(item.raw_input, '0x') || '0x') as Hex,
      blockNumber,
      timestamp: timestampIso(item.timestamp),
      success,
      method: stringValue(item.method) || undefined,
      nonce: numberOrNull(item.nonce),
      type: numberOrNull(item.type) ?? 2,
      gasLimit: typeof item.gas_limit === 'string' ? item.gas_limit : null,
      gasUsed: typeof item.gas_used === 'string' ? item.gas_used : null,
      effectiveGasPrice: typeof item.gas_price === 'string' ? item.gas_price : null,
      feeWei: typeof fee === 'string' ? fee : null,
      finalizedBlock,
      explorerFinality: typeof item.finality === 'string' ? item.finality : null,
    });
  });
  return { ok: true, data: txs.filter((t) => !!t.hash) };
}

async function fetchBlockscoutWithdrawals(chain: ChainConfig, address: string): Promise<ExplorerResult> {
  const base = chain.qmsWallet.historyApi.replace(/\/$/, '');
  const res = await fetchJson(`${base}/addresses/${address}/withdrawals`);
  if (!res.ok) return { ok: false, data: [], error: res.error };
  const body = res.body === null ? { items: [] } : asRecord(res.body);
  const items = Array.isArray(body.items) ? body.items : [];
  const now = new Date().toISOString();
  const withdrawals: TxRecord[] = items.map((raw) => {
    const item = asRecord(raw);
    const blockNumber = numberOrNull(item.block_number);
    const index = String(item.index ?? `${blockNumber ?? 0}`);
    const ts = timestampIso(item.timestamp);
    const amount = stringValue(item.amount, '0');
    return {
      id: `withdrawal:${chain.chainId}:${address.toLowerCase()}:${index}`,
      chainId: chain.chainId,
      from: '0x0000000000000000000000000000000000000000',
      to: address,
      valueWei: amount,
      data: '0x',
      nonce: -1,
      type: 0,
      gasLimit: '0',
      maxFeePerGas: '0',
      maxPriorityFeePerGas: '0',
      hash: null,
      blockNumber: blockNumber === null ? null : String(blockNumber),
      blockHash: null,
      status: 'finalized',
      source: 'withdrawal',
      method: 'withdrawal',
      createdAt: ts === new Date(0).toISOString() ? now : ts,
      updatedAt: now,
    };
  });
  return { ok: true, data: withdrawals };
}

async function fetchEtherscanTxs(chain: ChainConfig, address: string, apiKey: string, finalizedBlock: bigint | null): Promise<ExplorerResult> {
  const params = new URLSearchParams({
    chainid: String(chain.chainId),
    module: 'account',
    action: 'txlist',
    address,
    page: '1',
    offset: '50',
    sort: 'desc',
    apikey: apiKey,
  });
  const res = await fetchJson(`${chain.qmsWallet.historyApi}?${params.toString()}`);
  if (!res.ok) return { ok: false, data: [], error: res.error };
  const body = asRecord(res.body);
  if (stringValue(body.status) !== '1') {
    // Etherscan returns status 0 + "No transactions found" for empty histories.
    if (stringValue(body.message).toLowerCase().includes('no transactions found')) return { ok: true, data: [] };
    return { ok: false, data: [], error: stringValue(body.result) || stringValue(body.message) || 'Etherscan error' };
  }
  const items = Array.isArray(body.result) ? body.result : [];
  const txs = items.map((raw) => {
    const item = asRecord(raw);
    const blockNumber = numberOrNull(item.blockNumber);
    const success = blockNumber === null || stringValue(item.txreceipt_status, '1') === '1' ? true : stringValue(item.isError) !== '1';
    const gasUsed = stringValue(item.gasUsed, '0');
    const gasPrice = stringValue(item.gasPrice, '0');
    let feeWei: string | null = null;
    try {
      feeWei = (hexToBigInt(gasUsed) * hexToBigInt(gasPrice)).toString();
    } catch {
      feeWei = null;
    }
    return toHistoryTx({
      chain,
      address,
      hash: stringValue(item.hash),
      from: stringValue(item.from) || null,
      to: stringValue(item.to) || null,
      valueWei: stringValue(item.value, '0'),
      data: (stringValue(item.input, '0x') || '0x') as Hex,
      blockNumber,
      timestamp: timestampIso(item.timeStamp),
      success,
      method: stringValue(item.functionName) || undefined,
      nonce: numberOrNull(item.nonce),
      type: 2,
      gasLimit: stringValue(item.gasLimit, '0'),
      gasUsed,
      effectiveGasPrice: gasPrice,
      feeWei,
      finalizedBlock,
    });
  });
  return { ok: true, data: txs.filter((t) => !!t.hash) };
}

async function getFinalizedBlock(chain: ChainConfig): Promise<bigint | null> {
  try {
    const block = await rpc<{ number?: string } | null>(chain.rpc[0] as string, 'eth_getBlockByNumber', ['finalized', false]);
    return block?.number ? hexToBigInt(block.number) : null;
  } catch {
    return null;
  }
}

export function mergeHistory(localTxs: TxRecord[], explorerTxs: TxRecord[], withdrawals: TxRecord[]): TxRecord[] {
  const byKey = new Map<string, TxRecord>();
  for (const tx of explorerTxs) byKey.set(tx.hash ? `tx:${tx.hash.toLowerCase()}` : tx.id, tx);
  for (const w of withdrawals) byKey.set(w.id, w);
  // Local records win over explorer records with the same hash (fresh RPC-polled state, pending records).
  for (const tx of localTxs) byKey.set(tx.hash ? `tx:${tx.hash.toLowerCase()}` : tx.id, tx);
  return [...byKey.values()].sort((a, b) => {
    const ta = Date.parse(a.createdAt) || 0;
    const tb = Date.parse(b.createdAt) || 0;
    if (ta !== tb) return tb - ta;
    return (Number(b.blockNumber ?? 0) - Number(a.blockNumber ?? 0)) || (b.nonce - a.nonce);
  });
}

export async function getActivity(params: {
  chain: ChainConfig;
  address: string;
  localTxs: TxRecord[];
  settings: StoredSettings;
  refresh?: boolean;
}): Promise<{ response: HistoryResponse; allTxs: TxRecord[] }> {
  const { chain, address, settings } = params;
  let allTxs = params.localTxs;
  if (params.refresh !== false) {
    const refreshed = await refreshTransactions(chain, allTxs);
    allTxs = refreshed.txs;
  }
  const finalizedBlock = await getFinalizedBlock(chain);
  const localForAddress = allTxs.filter((t) => t.chainId === chain.chainId && (t.from.toLowerCase() === address.toLowerCase() || t.to?.toLowerCase() === address.toLowerCase()));
  let explorerTxs: TxRecord[] = [];
  let withdrawals: TxRecord[] = [];
  let txError: string | null = null;
  let withdrawalError: string | null = null;
  let providerUsed: string = chain.qmsWallet.historyProvider;

  if (chain.qmsWallet.historyProvider === 'blockscout-v2') {
    const txRes = await fetchBlockscoutTxs(chain, address, finalizedBlock);
    if (txRes.ok) explorerTxs = txRes.data as TxRecord[];
    else txError = txRes.error ?? 'transactions unavailable';
    if (chain.qmsWallet.supportsWithdrawals) {
      const wRes = await fetchBlockscoutWithdrawals(chain, address);
      if (wRes.ok) withdrawals = wRes.data as TxRecord[];
      else withdrawalError = wRes.error ?? 'withdrawals unavailable';
    }
  } else if (chain.qmsWallet.historyProvider === 'etherscan-v2') {
    const apiKey = settings.etherscanApiKey?.trim();
    if (!apiKey) {
      txError = 'ETHERSCAN_API_KEY_MISSING';
    } else {
      const txRes = await fetchEtherscanTxs(chain, address, apiKey, finalizedBlock);
      if (txRes.ok) explorerTxs = txRes.data as TxRecord[];
      else txError = txRes.error ?? 'transactions unavailable';
      providerUsed = 'etherscan-v2';
    }
  }

  const items = mergeHistory(localForAddress, explorerTxs, withdrawals);
  let status: HistoryResponse['history']['status'];
  let message: string | undefined;
  if (!txError && !withdrawalError) {
    status = 'ok';
  } else if (explorerTxs.length > 0 || withdrawals.length > 0 || (txError === null && chain.qmsWallet.historyProvider === 'blockscout-v2')) {
    status = 'degraded';
    message = [txError, withdrawalError].filter(Boolean).join('; ');
  } else {
    status = 'local-only';
    message = [txError, withdrawalError].filter(Boolean).join('; ');
  }
  return {
    response: {
      items,
      history: { status, provider: providerUsed, ...(message ? { message } : {}) },
      finalizedBlock: finalizedBlock === null ? null : finalizedBlock.toString(),
    },
    allTxs,
  };
}
