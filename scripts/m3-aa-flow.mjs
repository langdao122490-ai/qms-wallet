// M3 acceptance flow on QMS Testnet:
//   A. CREATE2 passkey SmartAccount (P-256 WebAuthn-style signature) + Paymaster-sponsored QMS transfer.
//   B. Fresh EOA -> EIP-7702 delegation to SmartAccount implementation -> initialize -> Paymaster-sponsored transfer from the original address.
// Requires ALLOW_M3_FLOW=1. Uses testnet-only keys under .secrets; prints only public addresses/hashes.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { p256 } from '@noble/curves/p256';
import { concat, decodeFunctionResult, encodeAbiParameters, encodeFunctionData, formatEther, getAddress, hexToBytes, keccak256, pad, parseEther, stringToHex, toHex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { createBundler } from '../packages/bundler/bundler.mjs';
import { base64UrlEncode, buildAuthenticatorData, buildClientDataJSON, packAccountGasLimits, packGasFees, packPaymasterAndData, toRpcUserOp } from '../packages/bundler/aa-utils.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RPC = process.env.QMS_RPC_URL ?? 'https://rpc.testnet.qms.finance';
const CHAIN_ID = 19480;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const deployment = JSON.parse(fs.readFileSync(path.join(root, 'docs', 'm3-deployment.json'), 'utf8'));
const C = deployment.contracts;
const art = (name) => JSON.parse(fs.readFileSync(path.join(root, 'packages', 'contracts', 'artifacts', 'm3', `${name}.json`), 'utf8'));
const entryArt = JSON.parse(fs.readFileSync(path.join(root, 'node_modules', '@account-abstraction', 'contracts', 'artifacts', 'EntryPoint.json'), 'utf8'));
const wallet = JSON.parse(fs.readFileSync(path.join(root, '.secrets', 'm0-probe-wallet.json'), 'utf8'));
const operator = privateKeyToAccount(wallet.privateKey);
const bundlerWallet = JSON.parse(fs.readFileSync(path.join(root, '.secrets', 'm3-bundler-wallet.json'), 'utf8'));
let rpcId = 1;
async function rpc(method, params = [], timeoutMs = 30000) {
  const res = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: rpcId++, method, params }), signal: AbortSignal.timeout(timeoutMs) });
  const body = await res.json();
  if (body.error) throw new Error(`${method}: ${body.error.message} (code ${body.error.code})`);
  return body.result;
}
const toBig = (v) => (v == null || v === '0x' ? 0n : BigInt(v));
const q = (v) => `0x${BigInt(v).toString(16)}`;
async function read(to, abi, functionName, args = []) {
  const data = encodeFunctionData({ abi, functionName, args });
  const out = await rpc('eth_call', [{ to, data }, 'latest']);
  return decodeFunctionResult({ abi, functionName, data: out });
}
function nextBase(p) {
  const base = toBig(p.baseFeePerGas), used = toBig(p.gasUsed), limit = toBig(p.gasLimit), target = limit / 2n;
  if (used === target) return base;
  if (used > target) return base + (base * (used - target)) / target / 8n;
  const d = (base * (target - used)) / target / 8n;
  return base > d ? base - d : 0n;
}
async function fees() {
  const latest = await rpc('eth_getBlockByNumber', ['latest', false]);
  const next = nextBase(latest);
  let priority = toBig(await rpc('eth_maxPriorityFeePerGas'));
  if (priority === 0n) priority = 1_000_000_000n;
  return { nextBase: next, priority, maxFee: 2n * next + priority };
}
async function waitReceipt(hash, timeoutMs = 180000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const rc = await rpc('eth_getTransactionReceipt', [hash]);
    if (rc) return rc;
    await sleep(2500);
  }
  throw new Error(`receipt timeout ${hash}`);
}
async function waitFinal(blockNumber, timeoutMs = 180000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const fin = await rpc('eth_getBlockByNumber', ['finalized', false]);
    if (toBig(fin.number) >= BigInt(blockNumber)) return Number(toBig(fin.number));
    await sleep(2500);
  }
  throw new Error(`finality timeout for block ${blockNumber}`);
}
async function sendType2(to, value, data = '0x', gasLimitOverride) {
  const nonce = Number(toBig(await rpc('eth_getTransactionCount', [operator.address, 'pending'])));
  const f = await fees();
  let gas = gasLimitOverride;
  if (!gas) {
    const est = toBig(await rpc('eth_estimateGas', [{ from: operator.address, to, value: q(value), data }, 'latest']));
    gas = (est * 12000n + 9999n) / 10000n;
  }
  const raw = await operator.signTransaction({ type: 'eip1559', chainId: CHAIN_ID, nonce, maxFeePerGas: f.maxFee, maxPriorityFeePerGas: f.priority, gas, to, value, data });
  const hash = await rpc('eth_sendRawTransaction', [raw]);
  const receipt = await waitReceipt(hash);
  if (receipt.status !== '0x1') throw new Error(`type2 tx reverted: ${hash}`);
  return receipt;
}
async function bundlerCall(bundler, method, params = []) {
  const res = await fetch(bundler.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: rpcId++, method, params }) });
  const body = await res.json();
  if (body.error) { const e = new Error(`${method}: ${body.error.message}${body.error.data ? ` data=${String(body.error.data).slice(0, 200)}` : ''}`); e.code = body.error.code; e.data = body.error.data; throw e; }
  return body.result;
}
async function waitUserOp(bundler, userOpHash, label) {
  console.log(`[m3-flow] ${label} sent userOpHash=${userOpHash}; waiting for inclusion...`);
  const start = Date.now();
  while (Date.now() - start < 180000) {
    const rec = await bundlerCall(bundler, 'eth_getUserOperationReceipt', [userOpHash]);
    if (rec) {
      const block = Number(toBig(rec.receipt.blockNumber));
      const fin = await waitFinal(block);
      console.log(`[m3-flow] ${label} included block=${block} tx=${rec.receipt.transactionHash} finalizedBlock=${fin}`);
      return { userOpHash, txHash: rec.receipt.transactionHash, block, finalizedBlock: fin, success: rec.success, gasUsed: toBig(rec.receipt.gasUsed).toString() };
    }
    await sleep(2000);
  }
  throw new Error(`${label}: UserOperation receipt timeout`);
}

function buildPasskeySignature({ userOpHash, passkey, rpId }) {
  const challenge = base64UrlEncode(hexToBytes(userOpHash));
  const clientDataJSON = buildClientDataJSON(challenge, { type: 'webauthn.get', origin: `https://${rpId}` });
  const authData = buildAuthenticatorData(rpId, { flags: 0x05, signCount: 1 });
  const clientHash = crypto.createHash('sha256').update(clientDataJSON).digest();
  const digest = crypto.createHash('sha256').update(Buffer.concat([Buffer.from(authData), clientHash])).digest();
  const sig = p256.sign(new Uint8Array(digest), passkey.priv);
  const r = pad(toHex(sig.r), { size: 32 });
  const s = pad(toHex(sig.s), { size: 32 });
  return encodeAbiParameters([{ type: 'bytes' }, { type: 'bytes' }, { type: 'bytes32' }, { type: 'bytes32' }], [toHex(authData), toHex(clientDataJSON), r, s]);
}

async function baseUserOp({ sender, nonce, initCode = '0x', callData, f, paymaster = C.QmsPaymaster.address }) {
  return {
    sender,
    nonce: BigInt(nonce),
    initCode,
    callData,
    // 1.2M verification covers CREATE2 SmartAccount deployment (~747k) + initialize + passkey/ECDSA validation + EntryPoint overhead.
    accountGasLimits: packAccountGasLimits(1_200_000n, 100_000n),
    preVerificationGas: 80000n,
    gasFees: packGasFees(f.priority, f.maxFee),
    paymasterAndData: packPaymasterAndData(paymaster, 80000n, 50000n),
    signature: '0x',
  };
}

async function main() {
  if (process.env.ALLOW_M3_FLOW !== '1') { console.error('Set ALLOW_M3_FLOW=1 (QMS Testnet only)'); process.exit(2); }
  const startBalance = toBig(await rpc('eth_getBalance', [operator.address, 'latest']));
  console.log(`[m3-flow] operator=${operator.address} balance=${formatEther(startBalance)} QMS`);
  const bundler = await createBundler({ rpcUrl: RPC, bundlerPrivateKey: bundlerWallet.privateKey, entryPoint: C.EntryPoint.address, port: 0 });
  console.log(`[m3-flow] bundler=${bundler.url} beneficiary=${bundler.address}`);
  const results = { startedAt: new Date().toISOString(), network: 'QMS Testnet', chainId: CHAIN_ID, contracts: C, operator: operator.address };
  try {
    // ---------------- A. Passkey CREATE2 account + sponsored transfer ----------------
    const factory = art('SmartAccountFactory');
    const smart = art('SmartAccount');
    const passkeyVerifier = art('PasskeyVerifier');
    const priv = p256.utils.randomPrivateKey();
    const pub = p256.getPublicKey(priv, false);
    const x = toHex(pub.slice(1, 33));
    const y = toHex(pub.slice(33, 65));
    const verifierData = concat([x, y]);
    const salt = toBig('0x' + crypto.randomBytes(32).toString('hex'));
    const rpId = 'wallet.qms.test';
    const account = getAddress(await read(C.SmartAccountFactory.address, factory.abi, 'getAddress', [C.PasskeyVerifier.address, verifierData, salt]));
    console.log(`[m3-flow] predicted passkey account=${account}`);
    const recipient1 = getAddress('0x' + crypto.randomBytes(20).toString('hex'));
    // Give the counterfactual account some QMS so the sponsored UserOp can transfer 0.01 QMS.
    const fund1 = await sendType2(account, parseEther('0.01'));
    console.log(`[m3-flow] funded passkey account 0.01 QMS tx=${fund1.transactionHash}`);
    const f1 = await fees();
    const initCode = concat([C.SmartAccountFactory.address, encodeFunctionData({ abi: factory.abi, functionName: 'createAccount', args: [C.PasskeyVerifier.address, verifierData, salt] }).slice(2)]);
    const callData = encodeFunctionData({ abi: smart.abi, functionName: 'execute', args: [recipient1, parseEther('0.01'), '0x'] });
    const nonce1 = await read(C.EntryPoint.address, entryArt.abi, 'getNonce', [account, 0n]);
    const op1 = await baseUserOp({ sender: account, nonce: nonce1, initCode, callData, f: f1 });
    const hash1 = await read(C.EntryPoint.address, entryArt.abi, 'getUserOpHash', [op1]);
    op1.signature = buildPasskeySignature({ userOpHash: hash1, passkey: { priv }, rpId });
    const depositBefore = toBig(await read(C.EntryPoint.address, entryArt.abi, 'balanceOf', [C.QmsPaymaster.address]));
    let bundlerHash1;
    try { bundlerHash1 = await bundlerCall(bundler, 'eth_sendUserOperation', [toRpcUserOp(op1), C.EntryPoint.address]); }
    catch (e) { console.error('[m3-flow] passkey UserOp rejected by bundler:', e.message); throw e; }
    const rec1 = await waitUserOp(bundler, bundlerHash1, 'passkey-account-create+transfer');
    const depositAfter = toBig(await read(C.EntryPoint.address, entryArt.abi, 'balanceOf', [C.QmsPaymaster.address]));
    const acctBal1 = toBig(await rpc('eth_getBalance', [account, 'latest']));
    const recBal1 = toBig(await rpc('eth_getBalance', [recipient1, 'latest']));
    const code1 = await rpc('eth_getCode', [account, 'latest']);
    if (!rec1.success || code1 === '0x' || recBal1 !== parseEther('0.01') || acctBal1 !== 0n) throw new Error('Passkey account flow verification failed');
    if (depositAfter >= depositBefore) throw new Error('Paymaster deposit did not pay for the UserOp');
    results.passkeyAccount = {
      account, verifier: C.PasskeyVerifier.address, verifierData, credentialRpId: rpId, recipient: recipient1,
      fundingTx: fund1.transactionHash, userOpHash: bundlerHash1, userOpTx: rec1.txHash, block: rec1.block, finalizedBlock: rec1.finalizedBlock,
      success: rec1.success, accountBalanceAfterWei: acctBal1.toString(), recipientBalanceWei: recBal1.toString(),
      paymasterDepositBeforeWei: depositBefore.toString(), paymasterDepositAfterWei: depositAfter.toString(),
      paymasterPaidWei: (depositBefore - depositAfter).toString(), accountCodeBytes: (code1.length - 2) / 2,
    };
    console.log(`[m3-flow] PASS passkey sponsored transfer: account=${account} recipient=+0.01 QMS paymasterPaid=${formatEther(depositBefore - depositAfter)} QMS`);

    // ---------------- B. EIP-7702 upgrade of a fresh EOA + sponsored transfer ----------------
    const owner = privateKeyToAccount(generatePrivateKey());
    const recipient2 = getAddress('0x' + crypto.randomBytes(20).toString('hex'));
    const fund2 = await sendType2(owner.address, parseEther('0.05'));
    console.log(`[m3-flow] funded fresh EOA ${owner.address} 0.05 QMS tx=${fund2.transactionHash}`);
    const ecdsaVerifier = art('ECDSAVerifier');
    const ownerData = encodeAbiParameters([{ type: 'address' }], [owner.address]);
    const initData = encodeFunctionData({ abi: smart.abi, functionName: 'initialize', args: [C.ECDSAVerifier.address, ownerData] });
    const nonce7702 = Number(toBig(await rpc('eth_getTransactionCount', [owner.address, 'latest'])));
    const auth = await owner.signAuthorization({ chainId: CHAIN_ID, contractAddress: C.SmartAccountImplementation.address, nonce: nonce7702 + 1 });
    const f2 = await fees();
    const upgradeRaw = await owner.signTransaction({
      type: 'eip7702', chainId: CHAIN_ID, nonce: nonce7702, maxFeePerGas: f2.maxFee, maxPriorityFeePerGas: f2.priority,
      gas: 200000n, to: owner.address, value: 0n, data: initData, authorizationList: [auth],
    });
    const upgradeTx = await rpc('eth_sendRawTransaction', [upgradeRaw]);
    const upgradeRc = await waitReceipt(upgradeTx);
    if (upgradeRc.status !== '0x1') throw new Error(`7702 upgrade tx reverted: ${upgradeTx}`);
    const upgradeFinal = await waitFinal(Number(toBig(upgradeRc.blockNumber)));
    const code2 = await rpc('eth_getCode', [owner.address, 'latest']);
    const expectedDesignator = `0xef0100${C.SmartAccountImplementation.address.slice(2).toLowerCase()}`;
    if (code2.toLowerCase() !== expectedDesignator) throw new Error(`7702 delegation not active: ${code2}`);
    const verifierSet = (await read(owner.address, smart.abi, 'verifier', [])).toLowerCase();
    if (verifierSet !== C.ECDSAVerifier.address.toLowerCase()) throw new Error('7702 account verifier not initialized');
    console.log(`[m3-flow] 7702 upgrade tx=${upgradeTx} block=${toBig(upgradeRc.blockNumber)} code=${code2} verifier=${verifierSet}`);
    const f3 = await fees();
    const callData2 = encodeFunctionData({ abi: smart.abi, functionName: 'execute', args: [recipient2, parseEther('0.02'), '0x'] });
    const nonce2 = await read(C.EntryPoint.address, entryArt.abi, 'getNonce', [owner.address, 0n]);
    const op2 = await baseUserOp({ sender: owner.address, nonce: nonce2, callData: callData2, f: f3 });
    const hash2 = await read(C.EntryPoint.address, entryArt.abi, 'getUserOpHash', [op2]);
    op2.signature = await owner.sign({ hash: hash2 });
    let bundlerHash2;
    try { bundlerHash2 = await bundlerCall(bundler, 'eth_sendUserOperation', [toRpcUserOp(op2), C.EntryPoint.address]); }
    catch (e) { console.error('[m3-flow] 7702 UserOp rejected by bundler:', e.message); throw e; }
    const rec2 = await waitUserOp(bundler, bundlerHash2, '7702-account-sponsored-transfer');
    const ownerBalAfter = toBig(await rpc('eth_getBalance', [owner.address, 'latest']));
    const recBal2 = toBig(await rpc('eth_getBalance', [recipient2, 'latest']));
    const upgradeFee = toBig(upgradeRc.gasUsed) * toBig(upgradeRc.effectiveGasPrice);
    const expectedOwnerBal = parseEther('0.03') - upgradeFee;
    // The 0.02 transfer UserOp is sponsored; the owner only paid gas for the one-time 7702 upgrade transaction.
    if (!rec2.success || recBal2 !== parseEther('0.02') || ownerBalAfter !== expectedOwnerBal) {
      throw new Error(`7702 flow verification failed: owner=${ownerBalAfter} expected=${expectedOwnerBal} rec=${recBal2}`);
    }
    results.eip7702Account = {
      address: owner.address, verifier: C.ECDSAVerifier.address, owner: owner.address, implementation: C.SmartAccountImplementation.address,
      fundingTx: fund2.transactionHash, upgradeTx, upgradeBlock: Number(toBig(upgradeRc.blockNumber)), upgradeFinalizedBlock: upgradeFinal,
      codeAfterUpgrade: code2, initializeCalldata: initData, recipient: recipient2, userOpHash: bundlerHash2, userOpTx: rec2.txHash,
      block: rec2.block, finalizedBlock: rec2.finalizedBlock, success: rec2.success, ownerBalanceAfterWei: ownerBalAfter.toString(),
      upgradeTxFeeWei: upgradeFee.toString(), ownerBalanceExpectedWei: expectedOwnerBal.toString(), recipientBalanceWei: recBal2.toString(),
      note: 'UserOp transfer gas was sponsored by QmsPaymaster; owner only paid gas for the one-time 7702 upgrade transaction and transferred 0.02 QMS.',
    };
    console.log(`[m3-flow] PASS 7702 sponsored transfer: owner=${owner.address} recipient=+0.02 QMS ownerRemaining=${formatEther(ownerBalAfter)} QMS`);
    results.ok = true;
    results.finishedAt = new Date().toISOString();
    results.operatorBalanceBefore = formatEther(startBalance);
    results.operatorBalanceAfter = formatEther(toBig(await rpc('eth_getBalance', [operator.address, 'latest'])));
    fs.writeFileSync(path.join(root, 'docs', 'm3-aa-flow-results.json'), JSON.stringify(results, null, 2) + '\n');
    console.log(`[m3-flow] DONE operator balance ${results.operatorBalanceBefore} -> ${results.operatorBalanceAfter} QMS`);
  } finally {
    await bundler.close();
  }
}
main().catch((error) => {
  const results = { ok: false, error: error instanceof Error ? error.stack ?? error.message : String(error), finishedAt: new Date().toISOString() };
  fs.writeFileSync(path.join(root, 'docs', 'm3-aa-flow-results.json'), JSON.stringify(results, null, 2) + '\n');
  console.error('[m3-flow] FAILED', error);
  process.exitCode = 1;
});
