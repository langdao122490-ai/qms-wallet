// M0 funded probe for QMS Testnet (explicit opt-in required):
//   ALLOW_M0_FUNDED_BROADCAST=1 node scripts/m0-funded.mjs
//
// What it does, in order (each step is persisted to .secrets/m0-funded-state.json so a rerun resumes):
//   1. Compiles packages/contracts/src/M0Probe.sol with solc-js and deploys it with a type-2 tx.
//   2. Verifies the source on QMSScan (Blockscout v2 standard-input endpoint).
//   3. Sends a type-4 (EIP-7702) self-authorization tx delegating the probe EOA to M0Probe.
//   4. Calls setValue(42) THROUGH the delegated EOA and checks value()/storage slot 0.
//   5. Waits for explicit finalized on every transaction.
//
// Secrets: reads .secrets/m0-probe-wallet.json and never prints its privateKey.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import solc from 'solc';
import {
  concat,
  encodeFunctionData,
  formatEther,
  formatGwei,
  keccak256,
  parseAbi,
  decodeFunctionResult,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const RPC_URL = process.env.QMS_RPC_URL ?? 'https://rpc.testnet.qms.finance';
const EXPLORER = process.env.QMS_EXPLORER_URL ?? 'https://testnet.qmsscan.io';
const CHAIN_ID = 19480;
const WALLET_FILE = path.join(ROOT, '.secrets', 'm0-probe-wallet.json');
const STATE_FILE = path.join(ROOT, '.secrets', 'm0-funded-state.json');
const OUT_FILE = path.join(ROOT, 'docs', 'm0-funded-results.json');
const CONTRACT_SOURCE_FILE = path.join(ROOT, 'packages', 'contracts', 'src', 'M0Probe.sol');
const SOURCE_NAME = 'src/M0Probe.sol';
const CONTRACT_NAME = 'M0Probe';
const ABI = parseAbi([
  'function value() view returns (uint256)',
  'function setValue(uint256 newValue)',
  'function increment() returns (uint256)',
  'event ValueChanged(uint256 indexed previousValue, uint256 indexed newValue, address indexed caller)',
]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (process.env.ALLOW_M0_FUNDED_BROADCAST !== '1') {
  console.error('Refusing to broadcast. Set ALLOW_M0_FUNDED_BROADCAST=1 to run the funded QMS Testnet probe.');
  process.exit(2);
}
if (!fs.existsSync(WALLET_FILE)) {
  console.error(`Missing ${WALLET_FILE}`);
  process.exit(2);
}
const wallet = JSON.parse(fs.readFileSync(WALLET_FILE, 'utf8'));
const account = privateKeyToAccount(wallet.privateKey);
if (account.address.toLowerCase() !== wallet.address.toLowerCase()) throw new Error('Probe wallet file address/key mismatch');

let state = fs.existsSync(STATE_FILE) ? JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) : {};
state.sender ??= account.address;
state.rpc ??= RPC_URL;
state.chainId ??= CHAIN_ID;
state.startedAt ??= new Date().toISOString();
const saveState = () => fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2) + '\n');

let rpcId = 1;
async function rpc(method, params = [], { timeoutMs = 30000 } = {}) {
  const res = await fetch(RPC_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: rpcId++, method, params }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let body;
  try { body = JSON.parse(text); } catch { throw new Error(`Non-JSON RPC response (HTTP ${res.status}): ${text.slice(0, 200)}`); }
  if (body.error) {
    const err = new Error(`${method}: ${body.error.message} (code ${body.error.code})`);
    err.rpc = body.error;
    throw err;
  }
  return body.result;
}
const hexToBigInt = (hex) => (hex === '0x' || hex == null ? 0n : BigInt(hex));
const hexToNumber = (hex) => Number(hexToBigInt(hex));
const ceilDiv = (a, b) => (a + b - 1n) / b;

function computeNextBaseFee(parent) {
  const parentBase = hexToBigInt(parent.baseFeePerGas);
  const parentGasUsed = hexToBigInt(parent.gasUsed);
  const target = hexToBigInt(parent.gasLimit) / 2n;
  if (parentGasUsed === target) return parentBase;
  if (parentGasUsed > target) return parentBase + (parentBase * (parentGasUsed - target)) / target / 8n;
  const delta = (parentBase * (target - parentGasUsed)) / target / 8n;
  return parentBase > delta ? parentBase - delta : 0n;
}

async function quoteFees() {
  const latest = await rpc('eth_getBlockByNumber', ['latest', false]);
  const nextBase = computeNextBaseFee(latest);
  const priorityRpc = hexToBigInt(await rpc('eth_maxPriorityFeePerGas'));
  const priority = priorityRpc > 0n ? priorityRpc : 200_000_000n;
  return {
    latestBlock: hexToNumber(latest.number),
    latestBaseFeePerGas: hexToBigInt(latest.baseFeePerGas).toString(),
    nextBaseFeePerGas: nextBase.toString(),
    maxPriorityFeePerGas: priority.toString(),
    maxFeePerGas: (2n * nextBase + priority).toString(),
    rule: 'maxFeePerGas = 2 * nextBaseFee + maxPriorityFeePerGas',
  };
}

async function estimateWithBuffer(tx) {
  const estimate = hexToBigInt(await rpc('eth_estimateGas', [tx, 'latest']));
  const gas = ceilDiv(estimate * 120n, 100n);
  return { estimate: estimate.toString(), gas: gas.toString() };
}

async function waitReceipt(hash, { timeoutMs = 240000, intervalMs = 2500 } = {}) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const receipt = await rpc('eth_getTransactionReceipt', [hash]);
    if (receipt) return receipt;
    await sleep(intervalMs);
  }
  throw new Error(`Timed out waiting for receipt ${hash}`);
}

async function waitFinalized(blockNumber, { timeoutMs = 240000, intervalMs = 2500 } = {}) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const fin = await rpc('eth_getBlockByNumber', ['finalized', false]);
    const finNumber = hexToNumber(fin.number);
    if (finNumber >= blockNumber) return { finalizedBlock: finNumber, finalizedHash: fin.hash, waitedMs: Date.now() - started };
    await sleep(intervalMs);
  }
  throw new Error(`Timed out waiting for finality of block ${blockNumber}`);
}

function normalizeReceipt(r, fees) {
  return {
    transactionHash: r.transactionHash,
    blockNumber: hexToNumber(r.blockNumber),
    blockHash: r.blockHash,
    status: r.status === '0x1' ? 'success' : 'reverted',
    from: r.from,
    to: r.to,
    contractAddress: r.contractAddress ?? null,
    gasUsed: hexToBigInt(r.gasUsed).toString(),
    effectiveGasPrice: r.effectiveGasPrice ? hexToBigInt(r.effectiveGasPrice).toString() : null,
    type: r.type ?? null,
    logsCount: r.logs?.length ?? 0,
    ...(fees ? { feeQuote: fees } : {}),
  };
}

async function finishTx(phaseKey, hash, { sentAt, fees, extra = {} }) {
  const receipt = await waitReceipt(hash);
  const fin = await waitFinalized(hexToNumber(receipt.blockNumber));
  state[phaseKey] = {
    hash,
    sentAt,
    ...extra,
    receipt: normalizeReceipt(receipt, fees),
    finality: fin,
  };
  saveState();
  if (receipt.status !== '0x1') throw new Error(`${phaseKey} reverted in block ${hexToNumber(receipt.blockNumber)}`);
  return state[phaseKey];
}

async function sendRaw(phaseKey, raw, fees, extra) {
  const sentAt = new Date().toISOString();
  const hash = await rpc('eth_sendRawTransaction', [raw]);
  state[phaseKey] = { hash, sentAt, ...extra };
  saveState();
  return finishTx(phaseKey, hash, { sentAt, fees, extra });
}

function compileProbe() {
  const source = fs.readFileSync(CONTRACT_SOURCE_FILE, 'utf8');
  const input = {
    language: 'Solidity',
    sources: { [SOURCE_NAME]: { content: source } },
    settings: {
      optimizer: { enabled: true, runs: 200 },
      evmVersion: 'prague',
      outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object', 'evm.deployedBytecode.object', 'metadata'] } },
    },
  };
  const output = JSON.parse(solc.compile(JSON.stringify(input)));
  const errors = (output.errors ?? []).filter((e) => e.severity === 'error');
  if (errors.length) throw new Error('solc errors:\n' + errors.map((e) => e.formattedMessage).join('\n'));
  const contract = output.contracts[SOURCE_NAME][CONTRACT_NAME];
  const rawVersion = solc.version(); // e.g. 0.8.39+commit.ce47f2c8.Emscripten.clang
  const shortVersion = rawVersion.replace(/\.Emscripten\.clang$/, '');
  return {
    standardInput: input,
    bytecode: '0x' + contract.evm.bytecode.object,
    deployedBytecode: '0x' + contract.evm.deployedBytecode.object,
    compilerVersion: `v${shortVersion}`,
    solcRawVersion: rawVersion,
    metadata: JSON.parse(contract.metadata),
  };
}

async function explorerJson(pathname, init) {
  const res = await fetch(`${EXPLORER}${pathname}`, { ...init, signal: AbortSignal.timeout(60000) });
  const text = await res.text();
  let body;
  try { body = JSON.parse(text); } catch { body = text.slice(0, 500); }
  return { status: res.status, ok: res.ok, body };
}

async function verifyOnQmsScan(address, compiled) {
  const endpoint = `${EXPLORER}/api/v2/smart-contracts/${address}/verification/via/standard-input`;
  const form = new FormData();
  form.append('compiler_version', compiled.compilerVersion);
  form.append('contract_name', CONTRACT_NAME);
  form.append('license_type', 'mit');
  form.append('autodetect_constructor_args', 'false');
  form.append('files[0]', new Blob([JSON.stringify(compiled.standardInput)], { type: 'application/json' }), 'standard-input.json');
  const submit = await explorerJson(`/api/v2/smart-contracts/${address}/verification/via/standard-input`, { method: 'POST', body: form });
  state.verification = { endpoint, submittedAt: new Date().toISOString(), compilerVersion: compiled.compilerVersion, submitStatus: submit.status, submitBody: submit.body };
  saveState();
  if (!submit.ok) return state.verification;

  const started = Date.now();
  let last = null;
  while (Date.now() - started < 180000) {
    const info = await explorerJson(`/api/v2/smart-contracts/${address}`, { method: 'GET', headers: { accept: 'application/json' } });
    if (info.ok && info.body && typeof info.body === 'object') {
      last = info.body;
      const status = last.verification_status ?? last.solidity_verification_status ?? null;
      if (last.is_verified === true || status === 'verified' || last.is_fully_verified === true) {
        state.verification = {
          ...state.verification,
          verified: true,
          waitedMs: Date.now() - started,
          finalStatus: status,
          isVerified: last.is_verified ?? null,
          isFullyVerified: last.is_fully_verified ?? null,
          verifiedAt: last.verified_at ?? null,
          sourceCodePresent: typeof last.source_code === 'string' && last.source_code.length > 0,
          name: last.name ?? null,
          compilerVersionReported: last.compiler_version ?? null,
        };
        saveState();
        return state.verification;
      }
    }
    await sleep(3000);
  }
  state.verification = {
    ...state.verification,
    verified: false,
    timeout: true,
    lastInfo: last ? Object.fromEntries(['is_verified','is_fully_verified','verification_status','name','compiler_version','language'].map((k) => [k, last[k]])) : null,
  };
  saveState();
  return state.verification;
}

async function main() {
  const compiled = compileProbe();
  const balance0 = hexToBigInt(await rpc('eth_getBalance', [account.address, 'latest']));
  console.log(`[m0-funded] sender=${account.address} balance=${formatEther(balance0)} QMS compiled=${compiled.compilerVersion} bytecode=${(compiled.bytecode.length-2)/2} bytes`);
  if (balance0 === 0n) throw new Error('Probe account has 0 QMS; fund it first.');

  // ---- 1. Deploy M0Probe (type 2, CREATE) ----
  if (!state.deployment?.hash) {
    const nonce = hexToNumber(await rpc('eth_getTransactionCount', [account.address, 'pending']));
    const fees = await quoteFees();
    const est = await estimateWithBuffer({ from: account.address, data: compiled.bytecode });
    const request = {
      type: 'eip1559', chainId: CHAIN_ID, nonce,
      maxFeePerGas: BigInt(fees.maxFeePerGas), maxPriorityFeePerGas: BigInt(fees.maxPriorityFeePerGas),
      gas: BigInt(est.gas), data: compiled.bytecode, value: 0n,
    };
    const raw = await account.signTransaction(request);
    console.log(`[m0-funded] deploying M0Probe nonce=${nonce} gas=${est.gas} (estimate ${est.estimate} +20%) maxFee=${formatGwei(BigInt(fees.maxFeePerGas))} gwei`);
    const done = await sendRaw('deployment', raw, fees, { nonce, gasEstimate: est.estimate, gasLimit: est.gas, compilerVersion: compiled.compilerVersion, constructorArgs: '' });
    console.log(`[m0-funded] deployment ${done.hash} block=${done.receipt.blockNumber} status=${done.receipt.status} contract=${done.receipt.contractAddress} finalizedBlock=${done.finality.finalizedBlock}`);
  } else {
    console.log(`[m0-funded] deployment already in state: ${state.deployment.hash}`);
    if (!state.deployment.finality) await finishTx('deployment', state.deployment.hash, { sentAt: state.deployment.sentAt, fees: state.deployment.receipt?.feeQuote, extra: { nonce: state.deployment.nonce, gasEstimate: state.deployment.gasEstimate, gasLimit: state.deployment.gasLimit, compilerVersion: state.deployment.compilerVersion, constructorArgs: '' } });
  }
  const deployed = state.deployment.receipt.contractAddress;
  if (!deployed) throw new Error('Deployment receipt has no contractAddress');
  const code = await rpc('eth_getCode', [deployed, 'latest']);
  if (code !== compiled.deployedBytecode) throw new Error(`Deployed bytecode mismatch for ${deployed}`);
  state.deployment.address = deployed;
  state.deployment.deployedCodeHash = keccak256(code);
  saveState();
  console.log(`[m0-funded] deployed code verified at ${deployed} (${(code.length-2)/2} bytes, hash ${state.deployment.deployedCodeHash})`);

  // ---- 2. Verify source on QMSScan ----
  if (!state.verification?.verified) {
    console.log('[m0-funded] submitting QMSScan verification (standard-input, multipart)...');
    const verification = await verifyOnQmsScan(deployed, compiled);
    console.log(`[m0-funded] verification result: verified=${verification.verified} submitStatus=${verification.submitStatus} body=${JSON.stringify(verification.submitBody).slice(0, 300)}`);
  } else {
    console.log('[m0-funded] verification already recorded as verified');
  }

  // ---- 3. Type-4 (EIP-7702) self-authorization ----
  await rpc('eth_getCode', [deployed, 'latest']);
  // The first attempt used empty calldata; after authorization was applied, calling M0Probe (no
  // receive/fallback) reverted, while the delegation itself persisted per EIP-7702. Keep that
  // reverted attempt as evidence and send a new type-4 tx that calls setValue(42) through the delegation.
  if (state.type4 && state.type4.receipt?.status === 'reverted' && !state.type4.callHash) {
    state.type4RevertedAttempts ??= [];
    state.type4RevertedAttempts.push({
      ...state.type4,
      failureReason: 'Empty-calldata call to the freshly delegated EOA executed M0Probe, which has no receive/fallback, so the execution reverted; EIP-7702 delegation was still applied and the account nonce advanced.',
    });
    delete state.type4;
    saveState();
  }
  if (!state.type4?.hash) {
    const nonce = hexToNumber(await rpc('eth_getTransactionCount', [account.address, 'pending']));
    // EIP-7702: the authorization list is processed AFTER the sender nonce is incremented.
    // For a self-authorization (sender == authority), auth.nonce must therefore be tx.nonce + 1.
    const authNonce = nonce + 1;
    const authorization = await account.signAuthorization({ chainId: CHAIN_ID, contractAddress: deployed, nonce: authNonce });
    const fees = await quoteFees();
    const gasLimit = 200000n; // manual M0 probe budget: intrinsic + authorization + delegated setValue call
    const data = encodeFunctionData({ abi: ABI, functionName: 'setValue', args: [42n] });
    const request = {
      type: 'eip7702', chainId: CHAIN_ID, nonce,
      maxFeePerGas: BigInt(fees.maxFeePerGas), maxPriorityFeePerGas: BigInt(fees.maxPriorityFeePerGas),
      gas: gasLimit, to: account.address, value: 0n, data, authorizationList: [authorization],
    };
    const raw = await account.signTransaction(request);
    const extra = {
      nonce, authorization: { chainId: authorization.chainId, address: authorization.address, nonce: authorization.nonce, yParity: authorization.yParity }, gasLimit: gasLimit.toString(),
      calldata: 'setValue(42)', data,
      note: 'self-authorization: auth.nonce = tx.nonce + 1 per EIP-7702 ordering; calldata executes through the new delegation',
    };
    console.log(`[m0-funded] sending type-4 self-authorization tx nonce=${nonce} authNonce=${authNonce} delegate=${deployed} gas=${gasLimit} calldata=setValue(42) maxFee=${formatGwei(BigInt(fees.maxFeePerGas))} gwei`);
    const done = await sendRaw('type4', raw, fees, extra);
    console.log(`[m0-funded] type4 ${done.hash} block=${done.receipt.blockNumber} status=${done.receipt.status} type=${done.receipt.type} finalizedBlock=${done.finality.finalizedBlock}`);
  } else {
    console.log(`[m0-funded] type4 already in state: ${state.type4.hash}`);
    if (!state.type4.finality) await finishTx('type4', state.type4.hash, { sentAt: state.type4.sentAt, fees: state.type4.receipt?.feeQuote, extra: { ...state.type4, receipt: undefined, finality: undefined } });
  }
  const expectedDesignator = ('0xef0100' + deployed.slice(2)).toLowerCase();
  const delegatedCode = (await rpc('eth_getCode', [account.address, 'latest'])).toLowerCase();
  state.type4.delegationDesignatorExpected = expectedDesignator;
  state.type4.delegationDesignatorObserved = delegatedCode;
  state.type4.delegationActive = delegatedCode === expectedDesignator;
  // Read value() immediately after the type-4 tx (delegated M0Probe ran setValue(42) in the EOA's storage).
  const valueSelector = encodeFunctionData({ abi: ABI, functionName: 'value' });
  const afterType4Raw = await rpc('eth_call', [{ to: account.address, data: valueSelector }, 'latest']);
  const afterType4Value = decodeFunctionResult({ abi: ABI, functionName: 'value', data: afterType4Raw });
  state.type4.afterType4Value = afterType4Value.toString();
  state.type4.eoaNonceAfterType4 = hexToNumber(await rpc('eth_getTransactionCount', [account.address, 'latest']));
  saveState();
  console.log(`[m0-funded] EOA code after type4: ${delegatedCode} (delegationActive=${state.type4.delegationActive}, value()=${afterType4Value})`);

  // ---- 4. Call setValue(77) through the delegated EOA via a normal type-2 tx ----
  const type4TxRecord = { ...state.type4 };
  if (!type4TxRecord.callHash) {
    const nonce = hexToNumber(await rpc('eth_getTransactionCount', [account.address, 'pending']));
    const data = encodeFunctionData({ abi: ABI, functionName: 'setValue', args: [77n] });
    const fees = await quoteFees();
    const est = await estimateWithBuffer({ from: account.address, to: account.address, data });
    const raw = await account.signTransaction({
      type: 'eip1559', chainId: CHAIN_ID, nonce,
      maxFeePerGas: BigInt(fees.maxFeePerGas), maxPriorityFeePerGas: BigInt(fees.maxPriorityFeePerGas),
      gas: BigInt(est.gas), to: account.address, value: 0n, data,
    });
    console.log(`[m0-funded] calling setValue(77) through delegated EOA nonce=${nonce} gas=${est.gas} (estimate ${est.estimate} +20%)`);
    const callRecord = await sendRaw('type4call', raw, fees, { nonce, gasEstimate: est.estimate, gasLimit: est.gas });
    state.type4 = { ...type4TxRecord, callHash: callRecord.hash, call: callRecord };
    delete state.type4call;
    saveState();
    console.log(`[m0-funded] setValue call ${callRecord.hash} block=${callRecord.receipt.blockNumber} status=${callRecord.receipt.status} finalizedBlock=${callRecord.finality.finalizedBlock}`);
  } else {
    console.log(`[m0-funded] setValue call already in state: ${type4TxRecord.callHash}`);
    state.type4 = type4TxRecord;
  }

  // ---- 5. Verify delegated execution result ----
  const callHash = state.type4.callHash;
  const valueData = encodeFunctionData({ abi: ABI, functionName: 'value' });
  const callResult = await rpc('eth_call', [{ to: account.address, data: valueData }, 'latest']);
  const decoded = decodeFunctionResult({ abi: ABI, functionName: 'value', data: callResult });
  const storage0 = await rpc('eth_getStorageAt', [account.address, '0x0', 'latest']);
  const codeAfterCall = (await rpc('eth_getCode', [account.address, 'latest'])).toLowerCase();
  const nonceAfter = hexToNumber(await rpc('eth_getTransactionCount', [account.address, 'latest']));
  const logs = (await rpc('eth_getTransactionReceipt', [callHash])).logs ?? [];
  state.type4.afterCall = {
    valueReturned: decoded.toString(),
    storageSlot0: storage0,
    codeAfterCall,
    delegationStillActive: codeAfterCall === expectedDesignator,
    eoaNonceAfter: nonceAfter,
    callLogsCount: logs.length,
    expectedValue: '77',
    passed: decoded === 77n && hexToBigInt(storage0) === 77n && codeAfterCall === expectedDesignator && state.type4.afterType4Value === '42',
  };
  saveState();
  console.log(`[m0-funded] delegated call result: value()=${decoded} storage0=${hexToBigInt(storage0)} codeActive=${codeAfterCall === expectedDesignator} nonce=${nonceAfter} passed=${state.type4.afterCall.passed}`);

  const balanceFinal = hexToBigInt(await rpc('eth_getBalance', [account.address, 'latest']));
  const results = {
    meta: {
      generatedAt: new Date().toISOString(),
      rpc: RPC_URL,
      explorer: EXPLORER,
      chainId: CHAIN_ID,
      sender: account.address,
      purpose: 'QMS Testnet M0 funded probe; testnet-only key under .secrets, never printed',
      nativeBalanceStartWei: balance0.toString(),
      nativeBalanceStart: formatEther(balance0),
      nativeBalanceFinalWei: balanceFinal.toString(),
      nativeBalanceFinal: formatEther(balanceFinal),
    },
    contract: {
      name: CONTRACT_NAME,
      sourceFile: CONTRACT_SOURCE_FILE,
      compilerVersion: compiled.compilerVersion,
      evmVersion: 'prague',
      optimizer: { enabled: true, runs: 200 },
      deployedAddress: deployed,
      deployedCodeHash: state.deployment.deployedCodeHash,
      deployedCodeBytes: (code.length - 2) / 2,
    },
    deployment: state.deployment,
    verification: state.verification,
    type4: state.type4,
    type4RevertedAttempts: state.type4RevertedAttempts ?? [],
  };
  fs.writeFileSync(OUT_FILE, JSON.stringify(results, null, 2) + '\n');
  console.log(`[m0-funded] wrote ${OUT_FILE}`);
  console.log(`[m0-funded] balances: start=${formatEther(balance0)} QMS final=${formatEther(balanceFinal)} QMS spent=${formatEther(balance0 - balanceFinal)} QMS`);
}

main().catch((err) => {
  console.error('[m0-funded] FAILED:', err?.message ?? err);
  const failed = {
    meta: { generatedAt: new Date().toISOString(), rpc: RPC_URL, explorer: EXPLORER, chainId: CHAIN_ID, sender: account.address },
    error: String(err?.stack ?? err),
    state,
  };
  fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
  fs.writeFileSync(OUT_FILE, JSON.stringify(failed, null, 2) + '\n');
  saveState();
  process.exitCode = 1;
});
