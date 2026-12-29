// M0 read-only probe for QMS Testnet.
// - No private keys are persisted or printed.
// - Raw type-3/type-4 transactions are signed with a fresh ephemeral key that
//   holds no funds, so they can reveal RPC type validation but cannot transfer value.
// - Writes docs/m0-probe-results.json and prints a compact summary.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  concat,
  formatEther,
  formatGwei,
  keccak256,
  numberToHex,
  pad,
  parseSignature,
  parseTransaction,
  stringToHex,
  toRlp,
} from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'docs', 'm0-probe-results.json');
const RPC_URL = process.env.QMS_RPC_URL ?? 'https://rpc.testnet.qms.finance';
const EXPLORER = process.env.QMS_EXPLORER_URL ?? 'https://testnet.qmsscan.io';
const CHAIN_ID = 19480;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = {
  meta: {
    generatedAt: new Date().toISOString(),
    rpcUrl: RPC_URL,
    explorer: EXPLORER,
    chainIdExpected: CHAIN_ID,
    note: 'All on-chain values below are live observations. See docs/qms-findings.md for interpretation.',
  },
  rpc: {},
  blocks: {},
  finality: {},
  fees: {},
  gasEstimates: {},
  predeploys: {},
  namespaces: {},
  txTypes: {},
  rawTypeProbes: {},
  explorerApi: {},
  errors: [],
};

let idCounter = 1;
async function rpc(method, params = [], { timeoutMs = 30000 } = {}) {
  const started = Date.now();
  const res = await fetch(RPC_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: idCounter++, method, params }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error(`Non-JSON RPC response (HTTP ${res.status}): ${text.slice(0, 200)}`);
  }
  return { ...body, httpStatus: res.status, latencyMs: Date.now() - started };
}

function hexToBigInt(value) {
  if (value === null || value === undefined || value === '0x') return 0n;
  return BigInt(value);
}
function hexToNumber(value) {
  return Number(hexToBigInt(value));
}
function gwei(value) {
  return `${formatGwei(hexToBigInt(value))} gwei`;
}
function qms(value) {
  return `${formatEther(hexToBigInt(value))} QMS`;
}
function errorSummary(err) {
  return { code: err?.code ?? null, message: err?.message ?? String(err), data: err?.data ?? null };
}
function median(nums) {
  const s = [...nums].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
function mean(nums) {
  return nums.reduce((a, b) => a + b, 0) / nums.length;
}
function stddev(nums) {
  if (nums.length < 2) return 0;
  const m = mean(nums);
  return Math.sqrt(mean(nums.map((x) => (x - m) ** 2)));
}
function r2(n) {
  return Math.round(n * 100) / 100;
}

async function probeBasics() {
  const calls = [
    ['web3_clientVersion', []],
    ['eth_chainId', []],
    ['net_version', []],
    ['eth_blockNumber', []],
    ['eth_syncing', []],
    ['eth_accounts', []],
    ['eth_coinbase', []],
    ['eth_mining', []],
    ['eth_hashrate', []],
    ['eth_protocolVersion', []],
  ];
  const basic = {};
  for (const [method] of calls) {
    const r = await rpc(method);
    basic[method] = r.error ? { error: errorSummary(r.error) } : r.result;
  }
  results.rpc.basic = basic;
  results.rpc.chainIdHex = basic['eth_chainId'];
  results.rpc.chainId = basic['eth_chainId'] ? Number(BigInt(basic['eth_chainId'])) : null;
  results.rpc.chainIdMatches = results.rpc.chainId === CHAIN_ID;
}

async function probePredeploys() {
  const addresses = {
    Multicall3: '0xcA11bde05977b3631167028862bE2a173976CA11',
    Create2Deployer: '0x4e59b44847b379578588920cA78FbF26c0B4956C',
    Permit2: '0x000000000022D473030F116dDEE9F6B43aC78BA3',
  };
  for (const [name, address] of Object.entries(addresses)) {
    const latest = await rpc('eth_getCode', [address, 'latest']);
    const genesis = await rpc('eth_getCode', [address, '0x0']);
    const bal = await rpc('eth_getBalance', [address, 'latest']);
    results.predeploys[name] = {
      address,
      codeLengthLatest: latest.result ? (latest.result.length - 2) / 2 : 0,
      codeLengthAtGenesis: genesis.error ? null : genesis.result ? (genesis.result.length - 2) / 2 : 0,
      genesisError: genesis.error ? errorSummary(genesis.error) : null,
      codeHashLatest: latest.result && latest.result !== '0x' ? keccak256(latest.result) : null,
      balanceWei: bal.result ? hexToBigInt(bal.result).toString() : null,
    };
  }
}

async function probeNamespaces() {
  const tests = [
    ['rpc_modules', []],
    ['debug_traceBlockByNumber', ['latest', { tracer: 'callTracer' }]],
    ['debug_traceTransaction', ['0x' + '00'.repeat(32), { tracer: 'callTracer' }]],
    ['trace_block', ['latest']],
    ['txpool_status', []],
    ['admin_nodeInfo', []],
    ['eth_getProof', ['0x0000000000000000000000000000000000000000', [], 'latest']],
  ];
  for (const [method, params] of tests) {
    try {
      const r = await rpc(method, params);
      results.namespaces[method] = r.error ? { ok: false, error: errorSummary(r.error) } : { ok: true, result: r.result };
    } catch (e) {
      results.namespaces[method] = { ok: false, transportError: String(e) };
    }
  }
}

let recentBlocksCache = null;
async function fetchRecentBlocks(count, { fresh = false } = {}) {
  if (!fresh && recentBlocksCache) return recentBlocksCache;
  const latest = await rpc('eth_blockNumber');
  const latestNumber = hexToNumber(latest.result);
  const numbers = [];
  for (let n = latestNumber - count + 1; n <= latestNumber; n++) numbers.push(n);
  const blocks = [];
  // Use explicit ids equal to the block numbers, 8 requests per batch to stay friendly to the public endpoint.
  for (let i = 0; i < numbers.length; i += 8) {
    const chunk = numbers.slice(i, i + 8);
    const payload = chunk.map((n) => ({ jsonrpc: '2.0', id: n, method: 'eth_getBlockByNumber', params: [numberToHex(n), true] }));
    let parsed;
    for (let attempt = 0; attempt < 4; attempt++) {
      const res = await fetch(RPC_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(30000),
      });
      const text = await res.text();
      try {
        const body = JSON.parse(text);
        if (Array.isArray(body)) { parsed = body; break; }
      } catch { /* retry */ }
      if (attempt === 3) throw new Error(`Unexpected block batch response (HTTP ${res.status}): ${text.slice(0, 200)}`);
      await sleep(1000 * (attempt + 1));
    }
    const map = new Map(parsed.map((r) => [r.id, r]));
    for (const n of chunk) {
      const r = map.get(n);
      if (r?.result) blocks.push(r.result);
      else if (r?.error) results.errors.push({ section: 'blocks', block: n, error: errorSummary(r.error) });
    }
  }
  blocks.sort((a, b) => hexToNumber(a.number) - hexToNumber(b.number));
  recentBlocksCache = { latestNumber, blocks };
  return recentBlocksCache;
}

function analyzeBlocks(blocks) {
  const rows = blocks.map((b) => ({
    number: hexToNumber(b.number),
    hash: b.hash,
    parentHash: b.parentHash,
    timestamp: hexToNumber(b.timestamp),
    timestampIso: new Date(hexToNumber(b.timestamp) * 1000).toISOString(),
    txCount: b.transactions.length,
    txTypes: [...new Set(b.transactions.map((t) => (t.type === undefined ? 'legacy?' : hexToNumber(t.type))))].sort(),
    gasUsed: hexToBigInt(b.gasUsed).toString(),
    gasLimit: hexToBigInt(b.gasLimit).toString(),
    gasUsedPct: r2((Number(hexToBigInt(b.gasUsed)) / Number(hexToBigInt(b.gasLimit))) * 100),
    baseFeePerGas: b.baseFeePerGas ?? null,
    baseFeeGwei: b.baseFeePerGas ? formatGwei(hexToBigInt(b.baseFeePerGas)) : null,
    nextBaseFeeGwei: b.baseFeePerGas ? formatGwei(computeNextBaseFee(b)) : null,
    miner: b.miner,
    mixHash: b.mixHash ?? null,
    difficulty: b.difficulty ?? null,
    nonce: b.nonce ?? null,
    withdrawalsCount: b.withdrawals?.length ?? null,
    withdrawals: (b.withdrawals ?? []).map((w) => ({
      index: w.index,
      validatorIndex: w.validatorIndex,
      address: w.address,
      amountWei: w.amount,
      amount: formatEther(BigInt(w.amount) * 1_000_000_000n),
    })),
    blobGasUsed: b.blobGasUsed ?? null,
    excessBlobGas: b.excessBlobGas ?? null,
    sizeBytes: hexToNumber(b.size),
    totalDifficulty: b.totalDifficulty ?? null,
  }));
  const intervals = [];
  for (let i = 1; i < rows.length; i++) intervals.push(rows[i].timestamp - rows[i - 1].timestamp);
  const withdrawalsBlocks = rows.filter((r) => r.withdrawalsCount > 0);
  const blockWithWithdrawalOnly = withdrawalsBlocks.find((r) => r.withdrawalsCount > 0);
  let zeroTxWithWithdrawals = 0;
  let withdrawalRecipients = new Set();
  const txTypeCounts = {};
  for (const b of blocks) {
    if (b.transactions.length === 0 && (b.withdrawals?.length ?? 0) > 0) zeroTxWithWithdrawals++;
    for (const w of b.withdrawals ?? []) withdrawalRecipients.add(w.address);
    for (const t of b.transactions) {
      const ty = t.type === undefined ? 'legacy?' : hexToNumber(t.type);
      txTypeCounts[ty] = (txTypeCounts[ty] ?? 0) + 1;
    }
  }
  return {
    sampleSize: rows.length,
    fromBlock: rows[0]?.number,
    toBlock: rows.at(-1)?.number,
    timestamps: rows.map((r) => ({ number: r.number, timestamp: r.timestamp, iso: r.timestampIso, txCount: r.txCount })),
    blockIntervalsSeconds: intervals,
    blockIntervalStats: intervals.length
      ? {
          n: intervals.length,
          mean: r2(mean(intervals)),
          median: r2(median(intervals)),
          min: Math.min(...intervals),
          max: Math.max(...intervals),
          stdev: r2(stddev(intervals)),
        }
      : null,
    totalBlockSpanSeconds: rows.length > 1 ? rows.at(-1).timestamp - rows[0].timestamp : 0,
    txTypeCounts,
    transactionsPerBlock: { mean: r2(mean(rows.map((r) => r.txCount))), max: Math.max(...rows.map((r) => r.txCount)) },
    gasUsedPct: { mean: r2(mean(rows.map((r) => r.gasUsedPct))), max: Math.max(...rows.map((r) => r.gasUsedPct)) },
    baseFeesGwei: rows.map((r) => r.baseFeeGwei),
    nextBaseFeesGwei: rows.map((r) => r.nextBaseFeeGwei),
    mixHashValues: [...new Set(rows.map((r) => r.mixHash))],
    difficultyValues: [...new Set(rows.map((r) => r.difficulty))],
    nonceValues: [...new Set(rows.map((r) => r.nonce))].slice(0, 10),
    withdrawals: {
      blocksWithWithdrawals: withdrawalsBlocks.length,
      zeroTxBlocksWithWithdrawals: zeroTxWithWithdrawals,
      sampleRecipients: [...withdrawalRecipients].slice(0, 10),
      firstWithdrawalBlock: blockWithWithdrawalOnly
        ? {
            number: blockWithWithdrawalOnly.number,
            txCount: blockWithWithdrawalOnly.txCount,
            withdrawals: blockWithWithdrawalOnly.withdrawals,
            miner: blockWithWithdrawalOnly.miner,
          }
        : null,
    },
    blockRewardObservation: rows
      .filter((r) => r.withdrawalsCount > 0 && r.txCount === 0)
      .slice(0, 3)
      .map((r) => ({ number: r.number, timestampIso: r.timestampIso, miner: r.miner, withdrawals: r.withdrawals })),
  };
}

function computeNextBaseFee(parent) {
  const parentBase = hexToBigInt(parent.baseFeePerGas);
  const parentGasUsed = hexToBigInt(parent.gasUsed);
  const parentGasLimit = hexToBigInt(parent.gasLimit);
  const target = parentGasLimit / 2n;
  if (parentGasUsed === target) return parentBase;
  if (parentGasUsed > target) {
    const delta = parentBase * (parentGasUsed - target) / target / 8n;
    return parentBase + (delta > 0n ? delta : 1n);
  }
  const delta = parentBase * (target - parentGasUsed) / target / 8n;
  return parentBase > delta ? parentBase - delta : 0n;
}

function analyzeActualBaseFeeTransitions(blocks) {
  // For each parent -> child, compare the geth-style next base fee with the child's actual base fee.
  const checks = [];
  for (let i = 1; i < blocks.length; i++) {
    const parent = blocks[i - 1];
    const child = blocks[i];
    const predicted = computeNextBaseFee(parent);
    const actual = hexToBigInt(child.baseFeePerGas);
    checks.push({
      parent: hexToNumber(parent.number),
      child: hexToNumber(child.number),
      parentBaseFeeGwei: formatGwei(hexToBigInt(parent.baseFeePerGas)),
      parentGasUsedPct: r2((Number(hexToBigInt(parent.gasUsed)) / Number(hexToBigInt(parent.gasLimit))) * 100),
      predictedNextBaseFeeGwei: formatGwei(predicted),
      actualChildBaseFeeGwei: formatGwei(actual),
      deltaWei: (actual - predicted).toString(),
    });
  }
  return {
    allMatch: checks.every((c) => c.deltaWei === '0'),
    mismatches: checks.filter((c) => c.deltaWei !== '0'),
    checks,
  };
}

async function probeFinality() {
  const samples = [];
  for (let i = 0; i < 8; i++) {
    const [latest, safe, finalized] = await Promise.all([
      rpc('eth_getBlockByNumber', ['latest', false]),
      rpc('eth_getBlockByNumber', ['safe', false]),
      rpc('eth_getBlockByNumber', ['finalized', false]),
    ]);
    const sample = {
      at: new Date().toISOString(),
      latest: latest.result ? hexToNumber(latest.result.number) : null,
      safe: safe.result ? hexToNumber(safe.result.number) : null,
      finalized: finalized.result ? hexToNumber(finalized.result.number) : null,
      latestHash: latest.result?.hash ?? null,
      safeHash: safe.result?.hash ?? null,
      finalizedHash: finalized.result?.hash ?? null,
      safeEqualsFinalized: safe.result?.hash === finalized.result?.hash,
      lagLatestMinusFinalized: latest.result && finalized.result ? hexToNumber(latest.result.number) - hexToNumber(finalized.result.number) : null,
    };
    samples.push(sample);
    if (i < 7) await sleep(5000);
  }
  const lags = samples.map((s) => s.lagLatestMinusFinalized).filter((x) => x !== null);
  results.finality = {
    samples,
    allSafeEqualFinalized: samples.every((s) => s.safeEqualsFinalized),
    lagStats: lags.length ? { min: Math.min(...lags), max: Math.max(...lags), mean: r2(mean(lags)) } : null,
    finalizedAdvancedBy: samples.at(-1).finalized - samples[0].finalized,
    latestAdvancedBy: samples.at(-1).latest - samples[0].latest,
    observedSeconds: samples.length > 1 ? r2((new Date(samples.at(-1).at) - new Date(samples[0].at)) / 1000) : 0,
    note: 'Lag is an observation from 8 samples over ~35s, not a guaranteed finality time.',
  };
}

async function probeFees() {
  const latestBlockRes = await rpc('eth_getBlockByNumber', ['latest', true]);
  const latestBlock = latestBlockRes.result;
  const latestBase = hexToBigInt(latestBlock.baseFeePerGas);
  const nextBase = computeNextBaseFee(latestBlock);
  const gasPriceRes = await rpc('eth_gasPrice');
  const priorityRes = await rpc('eth_maxPriorityFeePerGas');
  const gasPrice = hexToBigInt(gasPriceRes.result);
  const priority = priorityRes.error ? null : hexToBigInt(priorityRes.result);
  const feeHistoryRes = await rpc('eth_feeHistory', ['0x5', 'latest', [25, 50, 75]]);
  const fh = feeHistoryRes.result;
  let priorities = [];
  if (fh?.reward?.length) {
    for (const row of fh.reward) priorities.push(row.map((x) => formatGwei(hexToBigInt(x))));
  }
  const feeHistoryBaseFees = (fh?.baseFeePerGas ?? []).map((x) => formatGwei(hexToBigInt(x)));
  const suggestedPriority = gasPrice - 2n * latestBase;
  results.fees = {
    latestBlock: hexToNumber(latestBlock.number),
    latestBaseFeeWei: latestBase.toString(),
    latestBaseFeeGwei: formatGwei(latestBase),
    predictedNextBaseFeeWei: nextBase.toString(),
    predictedNextBaseFeeGwei: formatGwei(nextBase),
    gasPriceWei: gasPrice.toString(),
    gasPriceGwei: formatGwei(gasPrice),
    maxPriorityFeePerGasWei: priority?.toString() ?? null,
    maxPriorityFeePerGasGwei: priority !== null ? formatGwei(priority) : null,
    maxPriorityFeePerGasError: priorityRes.error ? errorSummary(priorityRes.error) : null,
    gasPriceMinus2xLatestBaseWei: suggestedPriority.toString(),
    gasPriceMinus2xLatestBaseGwei: formatGwei(suggestedPriority < 0n ? 0n : suggestedPriority),
    qmsRuleCheck: priority !== null ? {
      expectedGasPriceWei: (priority + 2n * latestBase).toString(),
      actualGasPriceWei: gasPrice.toString(),
      gasPriceEqualsPriorityPlus2xLatestBase: gasPrice === priority + 2n * latestBase,
      note: 'If true, eth_gasPrice already includes 2x the latest base fee plus priority; using it as maxFee leaves no headroom for base-fee growth.',
    } : null,
    recommendedByQmsRule: {
      maxPriorityFeePerGasWei: (priority ?? 0n).toString(),
      maxFeePerGasWei: (2n * nextBase + (priority ?? 0n)).toString(),
      maxFeePerGasGwei: formatGwei(2n * nextBase + (priority ?? 0n)),
      note: 'maxFeePerGas = 2 * predicted next-block base fee + priority fee, per QMS docs.',
    },
    feeHistory: feeHistoryRes.error ? { error: errorSummary(feeHistoryRes.error) } : {
      oldestBlock: hexToNumber(fh.oldestBlock),
      baseFeePerGasGwei: feeHistoryBaseFees,
      gasUsedRatio: fh.gasUsedRatio,
      rewardPercentiles: [25, 50, 75],
      rewardsGwei: priorities,
    },
  };
  return latestBlock;
}

async function probeGasEstimates(latestBlock) {
  // Pick a funded sender from a recent transaction (read-only). Fall back to zero address with value 0.
  let sender = null;
  let source = null;
  if (latestBlock?.transactions?.length) {
    const tx = latestBlock.transactions.find((t) => t.from);
    if (tx) {
      sender = tx.from;
      source = `from transaction in block ${hexToNumber(latestBlock.number)}`;
    }
  }
  const zero = '0x0000000000000000000000000000000000000000';
  const dest = '0x000000000000000000000000000000000000dEaD';
  const cases = [];
  const addCase = async (name, tx, block = 'latest') => {
    const r = await rpc('eth_estimateGas', [tx, block]);
    cases.push({
      name,
      tx,
      ok: !r.error,
      gas: r.result ? hexToNumber(r.result) : null,
      gasWith20PctBuffer: r.result ? Number((BigInt(r.result) * 12000n + 9999n) / 10000n) : null,
      error: r.error ? errorSummary(r.error) : null,
    });
  };
  await addCase('zero-address self transfer, value 0', { from: zero, to: zero, value: '0x0' });
  await addCase('zero-address transfer to dead address, value 1 wei', { from: zero, to: dest, value: '0x1' });
  if (sender) {
    await addCase(`funded sender ${sender} simple transfer, value 0`, { from: sender, to: dest, value: '0x0' });
    await addCase(`funded sender ${sender} simple transfer, value 1 wei`, { from: sender, to: dest, value: '0x1' });
    await addCase(`funded sender ${sender} self transfer, value 1 wei`, { from: sender, to: sender, value: '0x1' });
  }
  // A call that reverts: use a known contract if one exists, otherwise PUSH1 0 PUSH1 0 REVERT via deployless? Not possible without code.
  results.gasEstimates = {
    senderUsed: sender,
    senderSource: source,
    cases,
    estimateGasForSimpleTransfer: cases.find((c) => c.ok && c.gas === 21000)?.gas ?? null,
    note: 'eth_estimateGas is state-dependent. The wallet applies ceil(estimate * 1.20) for all transfers/calls.',
  };
}

async function probePrecompiles() {
  const callRaw = async (to, data, gas = '0x989680') => {
    const r = await rpc('eth_call', [{ to, data, gas }, 'latest']);
    if (r.error) return { ok: false, error: errorSummary(r.error), output: null };
    return { ok: true, output: r.result, outputBytes: Math.max(0, (r.result.length - 2) / 2) };
  };
  const out = {};

  // 0x01 ecrecover: generate a throwaway key, sign a hash, recover via precompile.
  {
    const account = privateKeyToAccount(generatePrivateKey());
    const hash = keccak256(stringToHex('qms-m0-ecrecover-probe'));
    const sig = parseSignature(await account.sign({ hash }));
    const data = concat([hash, pad(numberToHex(sig.v ?? BigInt(sig.yParity ?? 0) + 27n), { size: 32 }), pad(numberToHex(sig.r), { size: 32 }), pad(numberToHex(sig.s), { size: 32 })]);
    const r = await callRaw('0x0000000000000000000000000000000000000001', data);
    const recovered = r.ok && r.output && r.output !== '0x' ? `0x${r.output.slice(-40)}` : null;
    out.ecrecover = {
      address: '0x0000000000000000000000000000000000000001',
      expected: account.address,
      recovered,
      ok: recovered?.toLowerCase() === account.address.toLowerCase(),
      ...r,
    };
  }

  // 0x02 sha256, 0x03 ripemd160, 0x04 identity
  {
    const data = stringToHex('abc');
    const r2 = await callRaw('0x0000000000000000000000000000000000000002', data);
    const expected2 = crypto.createHash('sha256').update('abc').digest('hex');
    out.sha256 = { address: '0x02', ...r2, expected: `0x${expected2}`, ok: r2.output === `0x${expected2}` };
    const r3 = await callRaw('0x0000000000000000000000000000000000000003', data);
    const ripemd = crypto.createHash('ripemd160').update('abc').digest('hex');
    const expected3 = `0x${'0'.repeat(24)}${ripemd}`;
    out.ripemd160 = { address: '0x03', ...r3, expected: expected3, ok: r3.output === expected3 };
    const r4 = await callRaw('0x0000000000000000000000000000000000000004', data);
    out.identity = { address: '0x04', ...r4, expected: data, ok: r4.output === data };
  }

  // 0x05 modexp: 3^5 mod 7 = 5. Header lengths are 32-byte words; payload values are compact.
  {
    const word = (n) => pad(numberToHex(n), { size: 32 });
    const data = concat([word(1), word(1), word(1), '0x030507']);
    const expected = '0x05';
    const r = await callRaw('0x0000000000000000000000000000000000000005', data);
    out.modexp = { address: '0x05', ...r, expected, ok: r.output === expected };
  }

  // 0x06 bn256Add, 0x07 bn256ScalarMul, 0x08 bn256Pairing (infinity inputs)
  {
    const zeros = (n) => `0x${'00'.repeat(n)}`;
    const r6 = await callRaw('0x0000000000000000000000000000000000000006', zeros(128));
    out.bn256Add = { address: '0x06', ...r6, ok: r6.output === zeros(64) };
    const r7 = await callRaw('0x0000000000000000000000000000000000000007', zeros(96));
    out.bn256ScalarMul = { address: '0x07', ...r7, ok: r7.output === zeros(64) };
    const r8 = await callRaw('0x0000000000000000000000000000000000000008', '0x');
    out.bn256Pairing = { address: '0x08', ...r8, ok: r8.output === pad('0x1', { size: 32 }) };
  }

  // 0x09 blake2f with 0 rounds: output must echo the 64-byte state h.
  {
    const iv = [
      0x6a09e667f3bcc908n, 0xbb67ae8584caa73bn, 0x3c6ef372fe94f82bn, 0xa54ff53a5f1d36f1n,
      0x510e527fade682d1n, 0x9b05688c2b3e6c1fn, 0x1f83d9abfb41bd6bn, 0x5be0cd19137e2179n,
    ];
    const h = concat(iv.map((x) => pad(numberToHex(x), { size: 8 })));
    const data = concat(['0x00000000', h, `0x${'00'.repeat(128)}`, `0x${'00'.repeat(16)}`, '0x01']);
    const r = await callRaw('0x0000000000000000000000000000000000000009', data);
    // EIP-152 test vector 5 (rounds=0, h=SHA-512 IV, m=0, t=0, f=1).
    const expected = '0x08c9bcf367e6096a3ba7ca8485ae67bb2bf894fe72f36e3cf1361d5f3af54fa5d182e6ad7f520e511f6c3e2b8c68059b9442be0454267ce079217e1319cde05b';
    out.blake2f = { address: '0x09', ...r, expected, ok: r.output === expected };
  }

  // 0x0a KZG point evaluation: left unprobed (needs a valid trusted-setup proof vector).
  out.kzgPointEvaluation = { address: '0x0a', probed: false, note: 'Requires a valid KZG proof/setup vector; not needed for the passkey decision.' };

  // 0x0b..0x11 BLS12-381 (EIP-2537) using infinity/zero inputs where possible.
  {
    const zeros = (n) => `0x${'00'.repeat(n)}`;
    const addrHex = (n) => `0x${n.toString(16).padStart(40, '0')}`;
    for (const [name, addr, data] of [
      ['blsMapFpToG1', addrHex(0x10), zeros(64)],
      ['blsMapFp2ToG2', addrHex(0x11), zeros(128)],
    ]) {
      const r = await callRaw(addr, data);
      out[name] = { address: addr, ...r, ok: r.ok && r.outputBytes > 0 };
    }
    const g1 = out.blsMapFpToG1.output;
    const g2 = out.blsMapFp2ToG2.output;
    const scalarOne = pad('0x1', { size: 32 });
    const checks = [
      ['blsG1Add', addrHex(0x0b), zeros(256), zeros(128)],
      ['blsG1Msm', addrHex(0x0c), `${g1}${scalarOne.slice(2)}`, g1], // one (G1 point, scalar=1) pair
      ['blsG2Add', addrHex(0x0d), zeros(512), zeros(256)],
      ['blsG2Msm', addrHex(0x0e), `${g2}${scalarOne.slice(2)}`, g2], // one (G2 point, scalar=1) pair
      // e(P, Q) for the two mapped points is not expected to be 1; 32-byte zero proves the pairing ran.
      ['blsPairing', addrHex(0x0f), `${g1.slice(2)}${g2.slice(2)}`, zeros(32)],
    ];
    for (const [name, addr, data, expected] of checks) {
      const r = await callRaw(addr, data);
      out[name] = { address: addr, ...r, expected, ok: r.output === expected };
    }
  }

  // 0x100 P-256 / secp256r1 (EIP-7951). Input: hash || r || s || x || y (160 bytes), output 32-byte 1/0.
  {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const jwk = publicKey.export({ format: 'jwk' });
    const x = Buffer.from(jwk.x, 'base64url');
    const y = Buffer.from(jwk.y, 'base64url');
    const message = Buffer.from('qms-m0-p256-probe');
    const digest = crypto.createHash('sha256').update(message).digest();
    const sig = crypto.sign('sha256', message, { key: privateKey, dsaEncoding: 'ieee-p1363' }); // raw r||s
    const r = sig.subarray(0, 32);
    const s = sig.subarray(32, 64);
    const data = `0x${Buffer.concat([digest, r, s, x, y]).toString('hex')}`;
    const good = await callRaw('0x0000000000000000000000000000000000000100', data);
    const badDigest = Buffer.from(digest);
    badDigest[0] ^= 0xff;
    const tamperedData = `0x${Buffer.concat([badDigest, r, s, x, y]).toString('hex')}`;
    const bad = await callRaw('0x0000000000000000000000000000000000000100', tamperedData);
    const one = pad('0x1', { size: 32 });
    out.p256 = {
      address: '0x0000000000000000000000000000000000000100',
      inputEncoding: '160 bytes: hash(32) || r(32) || s(32) || x(32) || y(32), EIP-7951 / RIP-7212 layout',
      validSignature: { ...good, ok: good.output === one },
      tamperedDigest: { ...bad, ok: bad.output === '0x', note: 'EIP-7951: valid signature returns 32-byte 1; invalid signature or invalid input returns empty (0x). An absent precompile also returns 0x, so the valid-signature test is what proves presence.' },
      verdict: good.output === one ? 'present-and-verifying' : 'not-available',
    };
  }

  results.precompiles = out;
}

async function probeTxTypesAndRaw() {
  // Scan observed tx types from the block sample.
  const recent = await fetchRecentBlocks(48);
  const txTypeCounts = {};
  const examples = {};
  for (const b of recent.blocks) {
    for (const t of b.transactions) {
      const ty = t.type === undefined ? 'legacy' : hexToNumber(t.type);
      txTypeCounts[ty] = (txTypeCounts[ty] ?? 0) + 1;
      if (!examples[ty]) {
        examples[ty] = { hash: t.hash, blockNumber: hexToNumber(b.number), from: t.from, to: t.to, typeHex: t.type, authorizationList: t.authorizationList ?? null };
      }
    }
  }
  results.txTypes = { sampledBlocks: recent.blocks.length, counts: txTypeCounts, examples, note: 'Observed types prove what was included in sampled blocks; raw probes below test RPC validation independently.' };

  // Fresh, unfunded, ephemeral account (not persisted, not printed as a secret).
  const account = privateKeyToAccount(generatePrivateKey());
  const chainId = CHAIN_ID;
  const maxFeePerGas = 2_000_000_000n;
  const maxPriorityFeePerGas = 1_000_000_000n;
  const gas = 100_000n;
  const to = '0x000000000000000000000000000000000000dEaD';
  const raw = { probeAddress: account.address, probeAddressBalanceWei: null, notes: [] };
  const bal = await rpc('eth_getBalance', [account.address, 'latest']);
  raw.probeAddressBalanceWei = hexToBigInt(bal.result).toString();

  // Type 3 (EIP-4844) hand-encoded and signed. QMS docs say eth_sendRawTransaction rejects it with -32003.
  {
    const rlpInt = (n) => (BigInt(n) === 0n ? '0x' : numberToHex(n));
    const fields = [
      rlpInt(chainId),
      rlpInt(7),
      rlpInt(maxPriorityFeePerGas),
      rlpInt(maxFeePerGas),
      rlpInt(gas),
      to,
      '0x', // value = 0 must be the canonical empty integer, not 0x00
      '0x',
      [],
      rlpInt(1_000_000_000n),
      ['0x01' + '11'.repeat(31)],
    ];
    const unsigned = concat(['0x03', toRlp(fields)]);
    const sig = parseSignature(await account.sign({ hash: keccak256(unsigned) }));
    const yParity = sig.yParity ?? Number(BigInt(sig.v ?? 27n) - 27n);
    const rawTx = concat([
      '0x03',
      toRlp([...fields, rlpInt(yParity), pad(numberToHex(sig.r), { size: 32 }), pad(numberToHex(sig.s), { size: 32 })]),
    ]);
    const r = await rpc('eth_sendRawTransaction', [rawTx]);
    raw.type3 = {
      sent: true,
      rawLengthBytes: (rawTx.length - 2) / 2,
      locallyDecodesAs: parseTransaction(rawTx).type,
      accepted: !r.error,
      result: r.result ?? null,
      error: r.error ? errorSummary(r.error) : null,
      note: 'QMS docs say type-3 is rejected with -32003; this live RPC rejected a locally valid EIP-4844 transaction earlier, at decode time, with -32602. Either way it is not accepted; the wallet must never construct type 3.',
    };
  }

  // Type 4 (EIP-7702) with one signed authorization (self-delegation to a harmless address).
  {
    try {
      const authorization = await account.signAuthorization({
        chainId,
        contractAddress: '0x0000000000000000000000000000000000001000',
        nonce: 8,
      });
      const request = {
        type: 'eip7702',
        chainId,
        nonce: 8,
        maxFeePerGas,
        maxPriorityFeePerGas,
        gas,
        to: account.address,
        value: 0n,
        data: '0x',
        authorizationList: [authorization],
      };
      const rawTx = await account.signTransaction(request);
      const r = await rpc('eth_sendRawTransaction', [rawTx]);
      raw.type4 = {
        sent: true,
        rawLengthBytes: (rawTx.length - 2) / 2,
        accepted: !r.error,
        result: r.result ?? null,
        error: r.error ? errorSummary(r.error) : null,
        note: 'Unfunded ephemeral sender: a supported type normally fails with insufficient funds; an unsupported type fails with -32003 before balance checks.',
      };
    } catch (e) {
      raw.type4 = { sent: false, constructionError: String(e?.stack ?? e) };
    }
  }

  // Type 2 control probe (supported type, unfunded sender) to compare error shape.
  {
    try {
      const rawTx = await account.signTransaction({
        type: 'eip1559',
        chainId,
        nonce: 9,
        maxFeePerGas,
        maxPriorityFeePerGas,
        gas,
        to,
        value: 0n,
        data: '0x',
      });
      const r = await rpc('eth_sendRawTransaction', [rawTx]);
      raw.type2Control = {
        sent: true,
        accepted: !r.error,
        result: r.result ?? null,
        error: r.error ? errorSummary(r.error) : null,
      };
    } catch (e) {
      raw.type2Control = { sent: false, constructionError: String(e?.stack ?? e) };
    }
  }

  results.rawTypeProbes = raw;
}

async function probeExplorer() {
  const apiBase = `${EXPLORER}/api/v2`;
  const get = async (url) => {
    try {
      const res = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(30000) });
      const text = await res.text();
      let body;
      try { body = JSON.parse(text); } catch { body = text.slice(0, 300); }
      return { status: res.status, body };
    } catch (e) {
      return { status: null, error: String(e) };
    }
  };
  const out = {};
  const stats = await get(`${apiBase}/stats`);
  out.stats = { status: stats.status, data: stats.body && typeof stats.body === 'object' ? stats.body : stats.body };

  const withdrawals = await get(`${apiBase}/withdrawals`);
  out.withdrawalsList = {
    status: withdrawals.status,
    count: Array.isArray(withdrawals.body?.items) ? withdrawals.body.items.length : null,
    firstItem: Array.isArray(withdrawals.body?.items) ? withdrawals.body.items[0] : null,
    keys: withdrawals.body && typeof withdrawals.body === 'object' ? Object.keys(withdrawals.body) : null,
  };

  const recent = await fetchRecentBlocks(48);
  const blocks = recent.blocks;
  let txExample = null;
  for (const b of blocks) {
    if (b.transactions?.length) { txExample = b.transactions[0]; break; }
  }
  const withdrawalAddress = blocks.flatMap((b) => b.withdrawals ?? [])[0]?.address ?? null;
  out.recentProbe = { txHash: txExample?.hash ?? null, txFrom: txExample?.from ?? null, txTo: txExample?.to ?? null, withdrawalAddress };

  if (txExample) {
    const tx = await get(`${apiBase}/transactions/${txExample.hash}`);
    out.transactionByHash = {
      status: tx.status,
      resultKeys: tx.body && typeof tx.body === 'object' ? Object.keys(tx.body).slice(0, 40) : null,
      hash: tx.body?.hash ?? null,
      statusField: tx.body?.status ?? null,
      blockNumber: tx.body?.block_number ?? null,
      rawError: tx.body?.message ?? null,
    };
    const addr = txExample.from;
    const addrTx = await get(`${apiBase}/addresses/${addr}/transactions`);
    out.addressTransactions = {
      address: addr,
      status: addrTx.status,
      count: Array.isArray(addrTx.body?.items) ? addrTx.body.items.length : null,
      keys: addrTx.body && typeof addrTx.body === 'object' ? Object.keys(addrTx.body) : null,
      firstItemKeys: Array.isArray(addrTx.body?.items) && addrTx.body.items[0] ? Object.keys(addrTx.body.items[0]) : null,
      nextPageParams: addrTx.body?.next_page_params ?? null,
    };
    const addrInfo = await get(`${apiBase}/addresses/${addr}`);
    out.addressInfo = {
      address: addr,
      status: addrInfo.status,
      keys: addrInfo.body && typeof addrInfo.body === 'object' ? Object.keys(addrInfo.body).slice(0, 40) : null,
      coinBalance: addrInfo.body?.coin_balance ?? null,
      hasCode: addrInfo.body?.has_code ?? null,
      rawError: addrInfo.body?.message ?? null,
    };
  }
  if (withdrawalAddress) {
    const wd = await get(`${apiBase}/addresses/${withdrawalAddress}/withdrawals`);
    out.addressWithdrawals = {
      address: withdrawalAddress,
      status: wd.status,
      count: Array.isArray(wd.body?.items) ? wd.body.items.length : null,
      keys: wd.body && typeof wd.body === 'object' ? Object.keys(wd.body) : null,
      firstItem: Array.isArray(wd.body?.items) ? wd.body.items[0] : null,
      rawError: wd.body?.message ?? null,
    };
    const wdInfo = await get(`${apiBase}/addresses/${withdrawalAddress}`);
    out.withdrawalRecipientAddressInfo = {
      address: withdrawalAddress,
      status: wdInfo.status,
      keys: wdInfo.body && typeof wdInfo.body === 'object' ? Object.keys(wdInfo.body).slice(0, 40) : null,
      rawError: wdInfo.body?.message ?? null,
    };
  }
  // Verify-via-standard-input availability can be checked without submitting source.
  const verifyGet = await get(`${apiBase}/smart-contracts/0x0000000000000000000000000000000000000000/verification/via/standard-input`);
  out.verifyViaStandardInputGet = { status: verifyGet.status, bodyPreview: typeof verifyGet.body === 'string' ? verifyGet.body.slice(0, 200) : verifyGet.body };
  results.explorerApi = out;
}

async function main() {
  const section = async (name, fn) => {
    const started = Date.now();
    try {
      const value = await fn();
      return value;
    } catch (e) {
      results.errors.push({ section: name, error: String(e?.stack ?? e) });
      console.error(`[m0] section ${name} failed:`, e?.message ?? e);
      return null;
    } finally {
      console.error(`[m0] ${name} done in ${Date.now() - started}ms`);
    }
  };

  await section('basics', probeBasics);
  await section('predeploys', probePredeploys);
  await section('namespaces', probeNamespaces);
  const recent = await section('blocks', async () => {
    const r = await fetchRecentBlocks(48);
    results.blocks = analyzeBlocks(r.blocks);
    results.blocks.baseFeeTransitionCheck = analyzeActualBaseFeeTransitions(r.blocks);
    return r;
  });
  await section('finality', probeFinality);
  const latestBlockForFees = await section('fees', probeFees);
  await section('gasEstimates', () => probeGasEstimates(latestBlockForFees));
  await section('precompiles', probePrecompiles);
  await section('txTypesAndRaw', probeTxTypesAndRaw);
  await section('explorerApi', probeExplorer);

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(results, null, 2) + '\n');

  console.log(JSON.stringify({
    out: OUT,
    chain: { id: results.rpc.chainId, client: results.rpc.basic?.['web3_clientVersion'], matches: results.rpc.chainIdMatches },
    blockSample: results.blocks.sampleSize,
    blockIntervalStats: results.blocks.blockIntervalStats,
    baseFeeTransitions: { allMatch: results.blocks.baseFeeTransitionCheck?.allMatch, mismatches: results.blocks.baseFeeTransitionCheck?.mismatches?.length },
    txTypeCounts: results.blocks.txTypeCounts,
    withdrawals: results.blocks.withdrawals && { blocksWith: results.blocks.withdrawals.blocksWithWithdrawals, zeroTxWithWithdrawals: results.blocks.withdrawals.zeroTxBlocksWithWithdrawals },
    finality: { safeEqFinalized: results.finality.allSafeEqualFinalized, lagStats: results.finality.lagStats, finalizedAdvancedBy: results.finality.finalizedAdvancedBy },
    fees: { latestBaseFeeGwei: results.fees.latestBaseFeeGwei, predictedNextBaseFeeGwei: results.fees.predictedNextBaseFeeGwei, gasPriceGwei: results.fees.gasPriceGwei, priorityGwei: results.fees.maxPriorityFeePerGasGwei, qmsRuleCheck: results.fees.qmsRuleCheck, recommended: results.fees.recommendedByQmsRule },
    estimate: results.gasEstimates.cases?.map((c) => ({ name: c.name, gas: c.gas, with20Pct: c.gasWith20PctBuffer, ok: c.ok, error: c.error?.message })),
    precompiles: Object.fromEntries(Object.entries(results.precompiles ?? {}).map(([k, v]) => [k, v.ok ?? v.verdict ?? v.probed ?? null])),
    predeploys: Object.fromEntries(Object.entries(results.predeploys ?? {}).map(([k, v]) => [k, { latestBytes: v.codeLengthLatest, genesisBytes: v.codeLengthAtGenesis, genesisError: v.genesisError?.message ?? null }])),
    namespaces: Object.fromEntries(Object.entries(results.namespaces ?? {}).map(([k, v]) => [k, v.ok ? 'ok' : (v.error?.code ?? 'error') + ' ' + (v.error?.message ?? v.transportError ?? '').slice(0, 80)])),
    rawType: { type2: results.rawTypeProbes.type2Control, type3: results.rawTypeProbes.type3, type4: results.rawTypeProbes.type4 },
    explorer: { stats: results.explorerApi.stats?.status, withdrawals: results.explorerApi.withdrawalsList?.status, tx: results.explorerApi.transactionByHash?.status, addrTx: results.explorerApi.addressTransactions?.status, addrWithdrawals: results.explorerApi.addressWithdrawals?.status, verifyGet: results.explorerApi.verifyViaStandardInputGet?.status },
    errors: results.errors,
  }, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
