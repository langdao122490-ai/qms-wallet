// Testnet-only helper: sends QMS on QMS Testnet from the M0 probe wallet to a test address.
// Usage: set ALLOW_TESTNET_FUND=1 and optionally TO / AMOUNT_QMS. Never use with real assets.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { formatEther, isAddress, parseEther } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RPC_URL = process.env.QMS_RPC_URL ?? 'https://rpc.testnet.qms.finance';
const CHAIN_ID = 19480;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let id = 1;
async function rpc(method, params = []) {
  const res = await fetch(RPC_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: id++, method, params }), signal: AbortSignal.timeout(30000) });
  const body = await res.json();
  if (body.error) throw new Error(`${method}: ${body.error.message}`);
  return body.result;
}
const q = (v) => `0x${BigInt(v).toString(16)}`;
function nextBase(p) {
  const base = BigInt(p.baseFeePerGas), used = BigInt(p.gasUsed), limit = BigInt(p.gasLimit), target = limit / 2n;
  if (used === target) return base;
  if (used > target) return base + (base * (used - target)) / target / 8n;
  const d = (base * (target - used)) / target / 8n;
  return base > d ? base - d : 0n;
}
async function wait(hash, wantFinal) {
  const start = Date.now();
  while (Date.now() - start < 240000) {
    const receipt = await rpc('eth_getTransactionReceipt', [hash]);
    if (receipt) {
      if (!wantFinal) return { receipt, finalized: false };
      const fin = await rpc('eth_getBlockByNumber', ['finalized', false]);
      if (BigInt(fin.number) >= BigInt(receipt.blockNumber)) return { receipt, finalized: true, finalizedBlock: Number(BigInt(fin.number)) };
    }
    await sleep(2500);
  }
  throw new Error('Timed out waiting for transaction');
}

export async function fundFromProbe(to, amountWei) {
  if (!isAddress(to)) throw new Error('Invalid recipient address');
  const wallet = JSON.parse(fs.readFileSync(path.join(ROOT, '.secrets', 'm0-probe-wallet.json'), 'utf8'));
  const account = privateKeyToAccount(wallet.privateKey);
  const latest = await rpc('eth_getBlockByNumber', ['latest', false]);
  const next = nextBase(latest);
  const priority = BigInt(await rpc('eth_maxPriorityFeePerGas'));
  const maxFee = 2n * next + priority;
  const nonce = Number(BigInt(await rpc('eth_getTransactionCount', [account.address, 'pending'])));
  const estimate = BigInt(await rpc('eth_estimateGas', [{ from: account.address, to, value: q(amountWei) }, 'latest']));
  const gas = (estimate * 12000n + 9999n) / 10000n;
  const raw = await account.signTransaction({ type: 'eip1559', chainId: CHAIN_ID, nonce, maxFeePerGas: maxFee, maxPriorityFeePerGas: priority, gas, to, value: amountWei });
  const hash = await rpc('eth_sendRawTransaction', [raw]);
  const done = await wait(hash, true);
  if (done.receipt.status !== '0x1') throw new Error(`Fund transaction reverted: ${hash}`);
  return { hash, from: account.address, to, amountWei: amountWei.toString(), amount: formatEther(amountWei), blockNumber: Number(BigInt(done.receipt.blockNumber)), finalizedBlock: done.finalizedBlock, nonce, gasLimit: gas.toString(), maxFeePerGas: maxFee.toString() };
}

async function main() {
  if (process.env.ALLOW_TESTNET_FUND !== '1') {
    console.error('Refusing to send. Set ALLOW_TESTNET_FUND=1 for QMS Testnet only.');
    process.exit(2);
  }
  const to = process.env.TO;
  if (!to) {
    console.error('Set TO=0x... (testnet recipient)');
    process.exit(2);
  }
  const result = await fundFromProbe(to, parseEther(process.env.AMOUNT_QMS ?? '0.3'));
  console.log(JSON.stringify(result, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => { console.error(error); process.exitCode = 1; });
}
