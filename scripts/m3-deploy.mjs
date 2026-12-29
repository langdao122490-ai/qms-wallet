// M3 deployment on QMS Testnet: official EntryPoint v0.8 bytecode + verifier/account/factory/paymaster artifacts.
// Requires ALLOW_M3_DEPLOY=1. Reads the testnet-only M0 probe key from .secrets and never prints it.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeAbiParameters, encodeFunctionData, parseEther } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RPC = process.env.QMS_RPC_URL ?? 'https://rpc.testnet.qms.finance';
const CHAIN_ID = 19480;
const STATE_FILE = path.join(root, '.secrets', 'm3-deployment.json');
const OUT_FILE = path.join(root, 'docs', 'm3-deployment.json');
const wallet = JSON.parse(fs.readFileSync(path.join(root, '.secrets', 'm0-probe-wallet.json'), 'utf8'));
const account = privateKeyToAccount(wallet.privateKey);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let state = fs.existsSync(STATE_FILE) ? JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) : {};
state.chainId = CHAIN_ID;
state.deployer = account.address;
state.contracts ??= {};
state.txs ??= [];
const save = () => { fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2) + '\n'); };
let rpcId = 1;
async function rpc(method, params = [], timeoutMs = 30000) {
  const res = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: rpcId++, method, params }), signal: AbortSignal.timeout(timeoutMs) });
  const body = await res.json();
  if (body.error) throw new Error(`${method}: ${body.error.message} (code ${body.error.code})`);
  return body.result;
}
const q = (v) => `0x${BigInt(v).toString(16)}`;
const toBig = (v) => (v == null || v === '0x' ? 0n : BigInt(v));
function nextBase(p) {
  const base = toBig(p.baseFeePerGas), used = toBig(p.gasUsed), limit = toBig(p.gasLimit), target = limit / 2n;
  if (used === target) return base;
  if (used > target) return base + (base * (used - target)) / target / 8n;
  const d = (base * (target - used)) / target / 8n;
  return base > d ? base - d : 0n;
}
async function quote() {
  const latest = await rpc('eth_getBlockByNumber', ['latest', false]);
  const next = nextBase(latest);
  let priority = toBig(await rpc('eth_maxPriorityFeePerGas'));
  if (priority === 0n) priority = 1_000_000_000n;
  return { maxPriorityFeePerGas: priority, maxFeePerGas: 2n * next + priority };
}
async function wait(hash, final = true) {
  const start = Date.now();
  while (Date.now() - start < 240000) {
    const receipt = await rpc('eth_getTransactionReceipt', [hash]);
    if (receipt) {
      if (!final) return receipt;
      const fin = await rpc('eth_getBlockByNumber', ['finalized', false]);
      if (toBig(fin.number) >= toBig(receipt.blockNumber)) return receipt;
    }
    await sleep(2500);
  }
  throw new Error(`Timed out waiting for ${hash}`);
}
async function sendTx(label, to, data, value = 0n) {
  const nonce = Number(toBig(await rpc('eth_getTransactionCount', [account.address, 'pending'])));
  const fees = await quote();
  let gas;
  try {
    const est = toBig(await rpc('eth_estimateGas', [{ from: account.address, to, data, value: q(value) }, 'latest']));
    gas = (est * 12000n + 9999n) / 10000n;
  } catch {
    gas = 8_000_000n;
  }
  const raw = await account.signTransaction({ type: 'eip1559', chainId: CHAIN_ID, nonce, maxFeePerGas: fees.maxFeePerGas, maxPriorityFeePerGas: fees.maxPriorityFeePerGas, gas, to, value, data });
  const hash = await rpc('eth_sendRawTransaction', [raw]);
  console.log(`[m3-deploy] ${label} tx=${hash} nonce=${nonce} gas=${gas}`);
  const receipt = await wait(hash, false);
  if (receipt.status !== '0x1') throw new Error(`${label} reverted in block ${toBig(receipt.blockNumber)}`);
  const entry = { label, hash, block: Number(toBig(receipt.blockNumber)), gasUsed: toBig(receipt.gasUsed).toString(), contractAddress: receipt.contractAddress ?? null };
  state.txs.push(entry); save();
  return receipt;
}
async function deploy(label, artifact) {
  if (state.contracts[label]) {
    const code = await rpc('eth_getCode', [state.contracts[label], 'latest']);
    if (code !== '0x') { console.log(`[m3-deploy] ${label} already at ${state.contracts[label]}`); return state.contracts[label]; }
  }
  const receipt = await sendTx(`deploy:${label}`, undefined, artifact.bytecode);
  state.contracts[label] = receipt.contractAddress; save();
  console.log(`[m3-deploy] ${label} deployed at ${receipt.contractAddress}`);
  return receipt.contractAddress;
}
async function call(label, to, abi, functionName, args = [], value = 0n) {
  const data = encodeFunctionData({ abi, functionName, args });
  const receipt = await sendTx(label, to, data, value);
  return receipt;
}
async function read(to, abi, functionName, args = []) {
  const data = encodeFunctionData({ abi, functionName, args });
  return rpc('eth_call', [{ to, data }, 'latest']);
}

async function main() {
  if (process.env.ALLOW_M3_DEPLOY !== '1') { console.error('Set ALLOW_M3_DEPLOY=1 to deploy M3 contracts to QMS Testnet.'); process.exit(2); }
  const balance = toBig(await rpc('eth_getBalance', [account.address, 'latest']));
  console.log(`[m3-deploy] deployer=${account.address} balance=${Number(balance) / 1e18} QMS`);
  if (balance < parseEther('0.3')) throw new Error('Deployer balance too low (need >= 0.3 QMS)');
  const art = (name) => JSON.parse(fs.readFileSync(path.join(root, 'packages', 'contracts', 'artifacts', 'm3', `${name}.json`), 'utf8'));
  const entryArtifact = JSON.parse(fs.readFileSync(path.join(root, 'node_modules', '@account-abstraction', 'contracts', 'artifacts', 'EntryPoint.json'), 'utf8'));
  const [ecdsa, passkey, factory, paymaster] = ['ECDSAVerifier', 'PasskeyVerifier', 'SmartAccountFactory', 'QmsPaymaster'].map(art);
  const entryCode = await rpc('eth_getCode', [state.contracts.EntryPoint ?? '0x0000000000000000000000000000000000000000', 'latest']).catch(() => '0x');
  void entryCode;
  const entryPoint = await deploy('EntryPoint', { bytecode: entryArtifact.bytecode });
  const ecdsaVerifier = await deploy('ECDSAVerifier', ecdsa);
  const passkeyVerifier = await deploy('PasskeyVerifier', passkey);
  const smartAccountArt = art('SmartAccount');
  const implementationArt = { bytecode: smartAccountArt.bytecode + encodeAbiParameters([{ type: 'address' }], [entryPoint]).slice(2) };
  const implementationAddress = await deploy('SmartAccountImplementation', implementationArt);
  const factoryArt = { bytecode: factory.bytecode + encodeAbiParameters([{ type: 'address' }], [entryPoint]).slice(2) };
  const factoryAddress = await deploy('SmartAccountFactory', factoryArt);
  const paymasterArt = { bytecode: paymaster.bytecode + encodeAbiParameters([{ type: 'address' }], [entryPoint]).slice(2) };
  const paymasterAddress = await deploy('QmsPaymaster', paymasterArt);

  // Configure paymaster allowlist once. Calls are cheap; use state flags to stay idempotent.
  state.config ??= {};
  if (!state.config.ecdsaAllowed) { await call('paymaster:allow:ecdsa', paymasterAddress, paymaster.abi, 'setAllowedVerifier', [ecdsaVerifier, true]); state.config.ecdsaAllowed = true; save(); }
  if (!state.config.passkeyAllowed) { await call('paymaster:allow:passkey', paymasterAddress, paymaster.abi, 'setAllowedVerifier', [passkeyVerifier, true]); state.config.passkeyAllowed = true; save(); }
  if (!state.config.maxCostSet) { await call('paymaster:maxCost', paymasterAddress, paymaster.abi, 'setMaxCostPerOp', [parseEther('0.05')]); state.config.maxCostSet = true; save(); }

  // Fund the paymaster deposit inside EntryPoint (idempotent threshold check).
  const deposit = toBig(await read(entryPoint, entryArtifact.abi, 'balanceOf', [paymasterAddress]));
  if (deposit < parseEther('0.5')) {
    const receipt = await call('paymaster:deposit', entryPoint, entryArtifact.abi, 'depositTo', [paymasterAddress], parseEther('1'));
    state.paymasterDeposit = { amount: parseEther('1').toString(), hash: receipt.transactionHash ?? null };
  } else {
    state.paymasterDeposit ??= { amount: deposit.toString(), note: 'existing deposit' };
  }
  const finalDeposit = toBig(await read(entryPoint, entryArtifact.abi, 'balanceOf', [paymasterAddress]));
  const lastBlock = Math.max(0, ...state.txs.map((t) => Number(t.block) || 0));
  console.log(`[m3-deploy] waiting for explicit finality of block >= ${lastBlock}`);
  const finStart = Date.now();
  while (Date.now() - finStart < 300000) {
    const fin = await rpc('eth_getBlockByNumber', ['finalized', false]);
    if (Number(toBig(fin.number)) >= lastBlock) { state.finalizedBlock = Number(toBig(fin.number)); break; }
    await sleep(2500);
  }
  if (!state.finalizedBlock) throw new Error('Deployment transactions did not finalize in time');
  state.entryPointVersion = '@account-abstraction/contracts@0.8.0 artifact';
  state.updatedAt = new Date().toISOString();
  save();

  const publicInfo = {
    network: 'QMS Testnet', chainId: CHAIN_ID, entryPointVersion: 'ERC-4337 v0.8', deployer: account.address,
    contracts: {
      EntryPoint: { address: entryPoint, artifact: '@account-abstraction/contracts@0.8.0/artifacts/EntryPoint.json', canonical: false, note: 'Official v0.8 bytecode deployed to QMS Testnet; not the canonical CREATE2 address.' },
      ECDSAVerifier: { address: ecdsaVerifier },
      PasskeyVerifier: { address: passkeyVerifier, precompile: '0x0000000000000000000000000000000000000100 (EIP-7951 P-256)' },
      SmartAccountImplementation: { address: implementationAddress, note: 'Deployed SmartAccount code used as the EIP-7702 delegation target; entryPoint immutable.' },
      SmartAccountFactory: { address: factoryAddress, implementation: implementationAddress, note: 'CREATE2 factory embeds SmartAccount creation code; entryPoint immutable per factory.' },
      QmsPaymaster: { address: paymasterAddress, owner: account.address, allowedVerifiers: [ecdsaVerifier, passkeyVerifier], maxCostPerOpWei: parseEther('0.05').toString(), entryPointDepositWei: finalDeposit.toString() },
    },
    transactions: state.txs, configuredAt: state.updatedAt,
  };
  fs.writeFileSync(OUT_FILE, JSON.stringify(publicInfo, null, 2) + '\n');
  console.log('[m3-deploy] DONE', JSON.stringify(publicInfo.contracts, null, 2));
}
main().catch((error) => { console.error('[m3-deploy] FAILED', error); process.exitCode = 1; });
