// Local mock QMS Testnet for Playwright E2E only. Never used by the production build.
import http from 'node:http';
import { keccak256, parseTransaction, recoverTransactionAddress, numberToHex, toHex } from 'viem';

const CHAIN_ID = 19480;
const BASE_FEE = 1_000_000_000n;
const PRIORITY_FEE = 1_000_000_000n;
const GAS_LIMIT = 30_000_000n;
const TARGET_GAS = 15_000_000n;
const FINALITY_LAG = 2;

export async function startMockServices() {
  const balances = new Map();
  const nonces = new Map();
  const txs = new Map();
  const receipts = new Map();
  const blocks = [];
  let head = 0;
  let closed = false;

  const hashOfBlock = (n) => keccak256(toHex(BigInt(n) + 0x5151n));
  function ensureBlock(n) {
    if (blocks[n]) return blocks[n];
    const prev = n > 0 ? ensureBlock(n - 1) : null;
    blocks[n] = {
      number: numberToHex(n),
      hash: hashOfBlock(n),
      parentHash: prev ? prev.hash : `0x${'00'.repeat(32)}`,
      timestamp: numberToHex(Math.floor(Date.now() / 1000)),
      baseFeePerGas: numberToHex(BASE_FEE),
      gasUsed: numberToHex(TARGET_GAS),
      gasLimit: numberToHex(GAS_LIMIT),
      transactions: [],
      miner: '0x0000000000000000000000000000000000000101',
      withdrawals: [],
    };
    return blocks[n];
  }
  ensureBlock(0);

  const timer = setInterval(() => {
    if (closed) return;
    head += 1;
    ensureBlock(head).timestamp = numberToHex(Math.floor(Date.now() / 1000));
  }, 700);
  timer.unref?.();

  const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
  const mempool = new Map();
  let holdBroadcast = false;
  const bumpFee = (v) => (v * 11000n + 9999n) / 10000n;

  function includeTransaction(entry) {
    const { tx, from, raw, hash, gas, value, maxFee, effective, gasUsed, priority } = entry;
    const expectedNonce = nonces.get(from) ?? 0;
    if (Number(tx.nonce) !== expectedNonce) return { error: `nonce too low: expected ${expectedNonce}` };
    const balance = balances.get(from) ?? 0n;
    if (balance < value + gas * maxFee) return { error: 'insufficient funds for gas * price + value' };
    const fee = gasUsed * effective;
    balances.set(from, balance - value - fee);
    nonces.set(from, expectedNonce + 1);
    const to = (tx.to ?? '0x0000000000000000000000000000000000000000').toLowerCase();
    balances.set(to, (balances.get(to) ?? 0n) + value);
    head += 1;
    const block = ensureBlock(head);
    block.transactions.push(hash);
    block.timestamp = numberToHex(Math.floor(Date.now() / 1000));
    const txObject = {
      hash, type: '0x2', chainId: numberToHex(CHAIN_ID), nonce: numberToHex(expectedNonce),
      blockHash: block.hash, blockNumber: block.number, transactionIndex: '0x0',
      from, to, value: numberToHex(value), gas: numberToHex(gas), gasPrice: numberToHex(effective),
      maxFeePerGas: numberToHex(maxFee), maxPriorityFeePerGas: numberToHex(priority),
      input: tx.data ?? '0x', v: '0x0', r: '0x0', s: '0x0', accessList: [],
    };
    const receipt = {
      transactionHash: hash, transactionIndex: '0x0', blockHash: block.hash, blockNumber: block.number,
      from, to, cumulativeGasUsed: numberToHex(gasUsed), gasUsed: numberToHex(gasUsed),
      effectiveGasPrice: numberToHex(effective), contractAddress: null, logs: [], logsBloom: `0x${'00'.repeat(256)}`,
      status: '0x1', type: '0x2',
    };
    txs.set(hash.toLowerCase(), txObject);
    receipts.set(hash.toLowerCase(), receipt);
    return { ok: true };
  }

  async function handleRpc(req) {
    const { id, method, params = [] } = req;
    const latestBlock = () => ensureBlock(head);
    const finalizedNumber = () => Math.max(0, head - FINALITY_LAG);
    const getBlock = (tag) => {
      if (tag === undefined || tag === null || tag === 'latest' || tag === 'pending') return latestBlock();
      if (tag === 'safe' || tag === 'finalized') return ensureBlock(finalizedNumber());
      if (typeof tag === 'string' && tag.startsWith('0x')) return blocks[Number(BigInt(tag))] ?? null;
      return latestBlock();
    };
    switch (method) {
      case 'eth_chainId': return { result: numberToHex(CHAIN_ID) };
      case 'net_version': return { result: String(CHAIN_ID) };
      case 'eth_blockNumber': return { result: numberToHex(head) };
      case 'eth_getBlockByNumber': {
        const block = getBlock(params[0]);
        if (!block) return { result: null };
        const full = !!params[1];
        return {
          result: {
            ...block,
            transactions: full ? block.transactions.map((h) => txs.get(h)).filter(Boolean) : block.transactions,
          },
        };
      }
      case 'eth_getBalance': {
        const addr = String(params[0]).toLowerCase();
        return { result: numberToHex(balances.get(addr) ?? 0n) };
      }
      case 'eth_getTransactionCount': {
        const addr = String(params[0]).toLowerCase();
        return { result: numberToHex(nonces.get(addr) ?? 0) };
      }
      case 'eth_getCode': return { result: '0x' };
      case 'eth_gasPrice': return { result: numberToHex(PRIORITY_FEE + 2n * BASE_FEE) };
      case 'eth_maxPriorityFeePerGas': return { result: numberToHex(PRIORITY_FEE) };
      case 'eth_feeHistory': {
        const count = Number(BigInt(params[0] ?? '0x1'));
        return {
          result: {
            oldestBlock: numberToHex(Math.max(0, head - count + 1)),
            baseFeePerGas: Array.from({ length: count + 1 }, () => numberToHex(BASE_FEE)),
            gasUsedRatio: Array.from({ length: count }, () => 0.5),
            reward: Array.from({ length: count }, () => [numberToHex(PRIORITY_FEE)]),
          },
        };
      }
      case 'eth_estimateGas': {
        const tx = params[0] ?? {};
        const data = tx.data ?? tx.input ?? '0x';
        return { result: numberToHex(data && data !== '0x' ? 50_000n : 21_000n) };
      }
      case 'eth_call': return { result: '0x' };
      case 'eth_getStorageAt': return { result: `0x${'00'.repeat(32)}` };
      case 'eth_getLogs': return { result: [] };
      case 'eth_getTransactionByHash': return { result: txs.get(String(params[0]).toLowerCase()) ?? null };
      case 'eth_getTransactionReceipt': return { result: receipts.get(String(params[0]).toLowerCase()) ?? null };
      case 'eth_sendRawTransaction': {
        const raw = String(params[0]);
        try {
          const tx = parseTransaction(raw);
          const from = (await recoverTransactionAddress({ serializedTransaction: raw })).toLowerCase();
          if (Number(tx.chainId) !== CHAIN_ID) return rpcError(id, -32000, 'wrong chain id');
          if (tx.type !== 'eip1559') return rpcError(id, -32003, 'mock only accepts EIP-1559 transactions');
          const expectedNonce = nonces.get(from) ?? 0;
          if (Number(tx.nonce) !== expectedNonce) return rpcError(id, -32000, `nonce too low: expected ${expectedNonce}`);
          const gas = tx.gas ?? 21_000n;
          const value = tx.value ?? 0n;
          const maxFee = tx.maxFeePerGas ?? 0n;
          const priority = tx.maxPriorityFeePerGas ?? 0n;
          if (maxFee < BASE_FEE + PRIORITY_FEE) return rpcError(id, -32000, 'max fee per gas less than block base fee');
          const effective = BASE_FEE + PRIORITY_FEE;
          const balance = balances.get(from) ?? 0n;
          if (balance < value + gas * maxFee) return rpcError(id, -32003, 'insufficient funds for gas * price + value');
          const gasUsed = tx.data && tx.data !== '0x' ? 50_000n : 21_000n;
          const hash = keccak256(raw);
          const key = `${from}:${expectedNonce}`;
          if (holdBroadcast) {
            const existing = mempool.get(key);
            if (existing && (maxFee < bumpFee(existing.maxFee) || priority < bumpFee(existing.priority))) {
              return rpcError(id, -32000, 'replacement transaction underpriced');
            }
            mempool.set(key, { tx, from, raw, hash, gas, value, maxFee, priority, effective, gasUsed });
            return { result: hash };
          }
          const included = includeTransaction({ tx, from, raw, hash, gas, value, maxFee, priority, effective, gasUsed });
          if (included.error) return rpcError(id, -32000, included.error);
          return { result: hash };
        } catch (error) {
          return rpcError(id, -32602, `failed to decode signed transaction: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      default:
        return rpcError(id, -32601, `mock does not implement ${method}`);
    }
  }

  async function readBody(req) {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const text = Buffer.concat(chunks).toString('utf8');
    if (!text) return null;
    const ct = req.headers['content-type'] ?? '';
    if (ct.includes('application/x-www-form-urlencoded')) return Object.fromEntries(new URLSearchParams(text));
    try { return JSON.parse(text); } catch { return text; }
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const send = (status, body, type = 'application/json') => {
      res.writeHead(status, { 'content-type': type, 'access-control-allow-origin': '*', 'cache-control': 'no-store' });
      res.end(typeof body === 'string' ? body : JSON.stringify(body));
    };
    try {
      if (req.method === 'OPTIONS') return send(204, '');
      if (req.method === 'POST' && url.pathname === '/rpc') {
        const body = await readBody(req);
        if (Array.isArray(body)) return send(200, await Promise.all(body.map((r) => handleRpc(r))));
        const out = await handleRpc(body);
        return send(200, { jsonrpc: '2.0', id: body.id, ...out });
      }
      if (req.method === 'POST' && url.pathname === '/admin/fund') {
        const body = await readBody(req);
        const addr = String(body.address).toLowerCase();
        balances.set(addr, (balances.get(addr) ?? 0n) + BigInt(body.wei));
        return send(200, { ok: true, address: addr, balanceWei: (balances.get(addr) ?? 0n).toString() });
      }
      if (req.method === 'POST' && url.pathname === '/admin/hold') {
        const body = await readBody(req);
        holdBroadcast = body.hold === true;
        let mined = 0;
        if (!holdBroadcast) {
          const entries = [...mempool.values()].sort((a, b) => Number(a.tx.nonce - b.tx.nonce));
          mempool.clear();
          for (const entry of entries) {
            const res = includeTransaction(entry);
            if (!res.error) mined += 1;
          }
        }
        return send(200, { ok: true, hold: holdBroadcast, mempool: mempool.size, mined });
      }
      if (req.method === 'GET' && url.pathname === '/admin/state') {
        return send(200, {
          head, finalized: Math.max(0, head - FINALITY_LAG),
          balances: Object.fromEntries([...balances.entries()].map(([k, v]) => [k, v.toString()])),
          nonces: Object.fromEntries(nonces.entries()),
          txCount: txs.size,
          txs: [...txs.values()].map((t) => ({ hash: t.hash, from: t.from, to: t.to, value: t.value, nonce: t.nonce, blockNumber: t.blockNumber })),
        });
      }
      if (url.pathname.startsWith('/api/v2/addresses/') && url.pathname.endsWith('/transactions')) {
        return send(200, { items: [], next_page_params: null });
      }
      if (url.pathname.startsWith('/api/v2/addresses/') && url.pathname.endsWith('/withdrawals')) {
        return send(200, { items: [], next_page_params: null });
      }
      if (req.method === 'GET' && (url.pathname === '/dapp' || url.pathname === '/')) {
        return send(200, `<!doctype html><html><head><meta charset="utf-8"><title>QMS Test dApp</title></head><body><h1>QMS Test dApp</h1><div id="status">loading</div><script src="/dapp.js"></script><script>window.addEventListener('load', () => { setTimeout(() => { document.getElementById('status').textContent = window.__qmsDetail ? 'provider-ready' : 'provider-missing'; }, 300); });</script></body></html>`, 'text/html; charset=utf-8');
      }
      if (req.method === 'GET' && url.pathname === '/dapp.js') {
        return send(200, `window.__qmsDetail = null; window.addEventListener('eip6963:announceProvider', (event) => { if (event.detail && event.detail.info && event.detail.info.rdns === 'io.qms.wallet') { window.__qmsDetail = event.detail; window.dispatchEvent(new CustomEvent('qms-test-ready', { detail: event.detail })); } }); window.dispatchEvent(new Event('eip6963:requestProvider'));`, 'text/javascript; charset=utf-8');
      }
      return send(404, { error: 'not found' });
    } catch (error) {
      return send(500, { error: error instanceof Error ? error.stack : String(error) });
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;
  return {
    port,
    rpcUrl: `${baseUrl}/rpc`,
    historyApi: `${baseUrl}/api/v2`,
    dappUrl: `${baseUrl}/dapp`,
    adminUrl: baseUrl,
    state: () => ({ head, finalized: Math.max(0, head - FINALITY_LAG), balances, nonces, txs }),
    close: async () => { closed = true; clearInterval(timer); await new Promise((resolve) => server.close(resolve)); },
  };
}
