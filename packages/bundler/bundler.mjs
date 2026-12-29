// Minimal self-hosted ERC-4337 v0.8 bundler for QMS Testnet development / acceptance.
// It is NOT a production bundler: no mempool, no reputation, no bundling of multiple ops, no simulation tracing.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeErrorResult, encodeFunctionData, getAddress, parseEther } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { packAccountGasLimits, packGasFees, packPaymasterAndData, toRpcUserOp } from './aa-utils.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');
const ENTRYPOINT_ABI = JSON.parse(fs.readFileSync(path.join(ROOT, 'node_modules', '@account-abstraction', 'contracts', 'artifacts', 'EntryPoint.json'), 'utf8')).abi;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let rpcId = 1;
async function rpc(rpcUrl, method, params = [], timeoutMs = 30000) {
  const res = await fetch(rpcUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: rpcId++, method, params }), signal: AbortSignal.timeout(timeoutMs) });
  const text = await res.text();
  let body;
  try { body = JSON.parse(text); } catch { throw new Error(`RPC non-JSON (HTTP ${res.status})`); }
  if (body.error) { const e = new Error(body.error.message ?? 'RPC error'); e.code = body.error.code; e.data = body.error.data; throw e; }
  return body.result;
}
const toBig = (v) => (v == null || v === '0x' ? 0n : BigInt(v));
const q = (v) => `0x${BigInt(v).toString(16)}`;

export async function createBundler({ rpcUrl, bundlerPrivateKey, entryPoint, port = 0, host = '127.0.0.1', chainId = 19480 }) {
  const signer = privateKeyToAccount(bundlerPrivateKey);
  const beneficiary = signer.address;
  const userOpReceipts = new Map(); // userOpHash -> { txHash, submittedAt }
  const txToUserOp = new Map();
  let sendQueue = Promise.resolve();

  async function feeQuote() {
    const latest = await rpc(rpcUrl, 'eth_getBlockByNumber', ['latest', false]);
    const base = toBig(latest.baseFeePerGas), used = toBig(latest.gasUsed), limit = toBig(latest.gasLimit), target = limit / 2n;
    let next;
    if (used === target) next = base;
    else if (used > target) next = base + (base * (used - target)) / target / 8n;
    else { const d = (base * (target - used)) / target / 8n; next = base > d ? base - d : 0n; }
    let priority = toBig(await rpc(rpcUrl, 'eth_maxPriorityFeePerGas').catch(() => '0x0'));
    if (priority === 0n) priority = 1_000_000_000n;
    return { maxPriorityFeePerGas: priority, maxFeePerGas: 2n * next + priority };
  }

  async function sendUserOperation(op) {
    const userOpHash = await rpc(rpcUrl, 'eth_call', [{ to: entryPoint, data: encodeFunctionData({ abi: ENTRYPOINT_ABI, functionName: 'getUserOpHash', args: [op] }) }, 'latest']);
    // Run sequentially so the bundler EOA nonce is deterministic.
    const run = async () => {
      const nonce = Number(toBig(await rpc(rpcUrl, 'eth_getTransactionCount', [beneficiary, 'pending'])));
      const fees = await feeQuote();
      // Use at least the userOp's own fee limits so the bundler transaction can include it.
      const maxFee = fees.maxFeePerGas > 2n * toBig('0x' + op.gasFees.slice(2 + 32)) ? fees.maxFeePerGas : 2n * toBig('0x' + op.gasFees.slice(2 + 32)) + fees.maxPriorityFeePerGas;
      const data = encodeFunctionData({ abi: ENTRYPOINT_ABI, functionName: 'handleOps', args: [[op], beneficiary] });
      let gas;
      try {
        const est = toBig(await rpc(rpcUrl, 'eth_estimateGas', [{ from: beneficiary, to: entryPoint, data }, 'latest']));
        gas = (est * 13000n + 9999n) / 10000n;
      } catch (e) {
        // Surface decoded EntryPoint validation failures to the caller instead of broadcasting a reverting handleOps.
        let reason = e.data ? String(e.data) : '';
        if (e.data) {
          try {
            const d = decodeErrorResult({ abi: ENTRYPOINT_ABI, data: e.data });
            reason = `${d.errorName}(${(d.args ?? []).map((a) => (typeof a === 'string' ? a : String(a))).join(', ')})`;
          } catch { reason = reason.slice(0, 300); }
        }
        const err = new Error(`handleOps simulation failed: ${reason || e.message}`);
        err.code = -32500;
        throw err;
      }
      const raw = await signer.signTransaction({ type: 'eip1559', chainId, nonce, maxFeePerGas: maxFee, maxPriorityFeePerGas: fees.maxPriorityFeePerGas, gas, to: entryPoint, value: 0n, data });
      const txHash = await rpc(rpcUrl, 'eth_sendRawTransaction', [raw]);
      userOpReceipts.set(userOpHash.toLowerCase(), { userOpHash, txHash, sender: op.sender, nonce: `0x${BigInt(op.nonce).toString(16)}`, submittedAt: Date.now() });
      txToUserOp.set(txHash.toLowerCase(), userOpHash.toLowerCase());
      return userOpHash;
    };
    const p = sendQueue.then(run, run);
    sendQueue = p.catch(() => undefined);
    return p;
  }

  async function getUserOperationReceipt(hash) {
    const entry = userOpReceipts.get(String(hash).toLowerCase());
    if (!entry) return null;
    const receipt = await rpc(rpcUrl, 'eth_getTransactionReceipt', [entry.txHash]);
    if (!receipt) return null;
    const success = receipt.status === '0x1';
    return {
      userOpHash: entry.userOpHash, entryPoint, sender: entry.sender, nonce: entry.nonce, success,
      receipt: { transactionHash: receipt.transactionHash, blockHash: receipt.blockHash, blockNumber: receipt.blockNumber, gasUsed: receipt.gasUsed, effectiveGasPrice: receipt.effectiveGasPrice, status: receipt.status, logs: receipt.logs ?? [] },
      logs: receipt.logs ?? [],
    };
  }

  function cors(res) {
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('access-control-allow-headers', 'content-type');
    res.setHeader('access-control-allow-methods', 'POST, OPTIONS');
  }
  const server = http.createServer(async (req, res) => {
    cors(res);
    if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
    if (req.method !== 'POST') { res.writeHead(405); res.end(); return; }
    let body = '';
    for await (const chunk of req) body += chunk;
    let rpcReq;
    try { rpcReq = JSON.parse(body); } catch { res.writeHead(400, { 'content-type': 'application/json' }); res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })); return; }
    const { id, method, params = [] } = rpcReq;
    const ok = (result) => ({ jsonrpc: '2.0', id, result });
    const fail = (code, message, data) => ({ jsonrpc: '2.0', id, error: { code, message, ...(data ? { data } : {}) } });
    let response;
    try {
      switch (method) {
        case 'eth_chainId': response = ok(q(chainId)); break;
        case 'eth_supportedEntryPoints': response = ok([entryPoint]); break;
        case 'eth_sendUserOperation': {
          const [op, ep] = params;
          if (!op || typeof op !== 'object') throw Object.assign(new Error('Invalid userOp'), { code: -32602 });
          if (String(ep).toLowerCase() !== entryPoint.toLowerCase()) throw Object.assign(new Error(`Unsupported EntryPoint ${ep}`), { code: -32602 });
          response = ok(await sendUserOperation(op));
          break;
        }
        case 'eth_getUserOperationReceipt': response = ok(await getUserOperationReceipt(params[0])); break;
        case 'eth_getUserOperationByHash': {
          const entry = userOpReceipts.get(String(params[0]).toLowerCase());
          response = ok(entry ? { userOpHash: entry.userOpHash, entryPoint, transactionHash: entry.txHash } : null);
          break;
        }
        default: response = fail(-32601, `Unsupported bundler method ${method}`);
      }
    } catch (error) {
      response = fail(error.code ?? -32500, error.message ?? 'Bundler error', error.data);
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(response));
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, resolve); });
  const actualPort = server.address().port;
  return {
    url: `http://${host}:${actualPort}/rpc`, port: actualPort, address: beneficiary, entryPoint,
    close: async () => { await sendQueue.catch(() => undefined); await new Promise((resolve) => server.close(resolve)); },
    stats: () => ({ userOps: userOpReceipts.size }),
  };
}

// Standalone: ALLOW_M3_BUNDLER=1 node packages/bundler/server.mjs
if (process.argv[1] && process.argv[1].endsWith('server.mjs')) {
  if (process.env.ALLOW_M3_BUNDLER !== '1') { console.error('Set ALLOW_M3_BUNDLER=1'); process.exit(2); }
  const root = ROOT;
  const deployment = JSON.parse(fs.readFileSync(path.join(root, 'docs', 'm3-deployment.json'), 'utf8'));
  const wallet = JSON.parse(fs.readFileSync(path.join(root, '.secrets', 'm3-bundler-wallet.json'), 'utf8'));
  const port = Number(process.env.M3_BUNDLER_PORT ?? 4337);
  const b = await createBundler({ rpcUrl: process.env.QMS_RPC_URL ?? 'https://rpc.testnet.qms.finance', bundlerPrivateKey: wallet.privateKey, entryPoint: deployment.contracts.EntryPoint.address, port });
  console.log(`[m3-bundler] listening ${b.url} beneficiary=${b.address} entryPoint=${b.entryPoint}`);
}
