// M3 smart-account service: WebAuthn passkey accounts, ECDSA 7702 accounts, Paymaster-sponsored UserOps and local bundler calls.
import {
  concat, decodeFunctionResult, encodeAbiParameters, encodeFunctionData, getAddress, isAddress, sha256, stringToHex,
} from 'viem';
import EntryPointArtifact from '../../packages/contracts/artifacts/m3/EntryPoint.json';
import FactoryArtifact from '../../packages/contracts/artifacts/m3/SmartAccountFactory.json';
import SmartAccountArtifact from '../../packages/contracts/artifacts/m3/SmartAccount.json';
import PasskeyVerifierArtifact from '../../packages/contracts/artifacts/m3/PasskeyVerifier.json';
import { QMS_M3 } from '../shared/m3';
import { AppError } from '../shared/errors';
import type {
  SmartAccountRecord, SmartOpRecord, SmartState, WebAuthnAssertionJSON, WebAuthnAttestationJSON, WebAuthnCreationOptionsJSON,
} from '../shared/types';
import { b64UrlDecode, b64UrlEncode, bytesToHex, concatBytes, hexToBytes, parseAttestationObject, parseDerSignature, verifyCreationClientData } from '../shared/webauthn';
import type { Keyring } from './keyring';
import { hexToBigInt, rpc, toQuantity } from './rpc';
import { store } from './store';

const ENTRY_ABI: any = EntryPointArtifact.abi;
const FACTORY_ABI: any = FactoryArtifact.abi;
const SMART_ABI: any = SmartAccountArtifact.abi;
const PENDING_TTL = 15 * 60 * 1000;

export interface SmartDeps { rpcUrl: string; bundlerUrl: string; walletId?: string; primaryWalletId?: string; }
function accountInWallet(account: SmartAccountRecord, deps: SmartDeps): boolean {
  if (!deps.walletId) return true;
  if (account.walletId) return account.walletId === deps.walletId;
  // Smart accounts created before multi-wallet support belong to the first (migrated) wallet.
  return deps.walletId === deps.primaryWalletId;
}
interface PendingRegistration { type: 'passkey-registration'; challenge: string; rpId: string; expectedOrigin: string; createdAt: number; }
interface PendingPasskeyOp { type: 'passkey-userop'; userOp: any; userOpHash: string; accountId: string; to: string; valueWei: string; createdAt: number; }
type PendingSmart = PendingRegistration | PendingPasskeyOp;

function randomHex(bytes: number): `0x${string}` {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return bytesToHex(arr);
}
function randomB64(bytes: number): string { return b64UrlEncode(hexToBytes(randomHex(bytes))); }
function nextBaseOf(block: { baseFeePerGas?: string; gasUsed: string; gasLimit: string }): bigint {
  const base = hexToBigInt(block.baseFeePerGas), used = hexToBigInt(block.gasUsed), limit = hexToBigInt(block.gasLimit), target = limit / 2n;
  if (used === target) return base;
  if (used > target) return base + (base * (used - target)) / target / 8n;
  const d = (base * (target - used)) / target / 8n;
  return base > d ? base - d : 0n;
}
async function quoteFees(rpcUrl: string): Promise<{ priority: bigint; maxFee: bigint }> {
  const latest = await rpc<{ baseFeePerGas?: string; gasUsed: string; gasLimit: string }>(rpcUrl, 'eth_getBlockByNumber', ['latest', false]);
  const next = nextBaseOf(latest);
  let priority = 1_000_000_000n;
  try { const p = hexToBigInt(await rpc<string>(rpcUrl, 'eth_maxPriorityFeePerGas', [])); if (p > 0n) priority = p; } catch { /* default */ }
  return { priority, maxFee: 2n * next + priority };
}
async function readContract(rpcUrl: string, to: string, abi: any, functionName: string, args: unknown[] = []): Promise<any> {
  const data = encodeFunctionData({ abi, functionName, args });
  const out = await rpc<string>(rpcUrl, 'eth_call', [{ to, data }, 'latest']);
  return decodeFunctionResult({ abi, functionName, data: out as `0x${string}` });
}
function packU128Pair(high: bigint, low: bigint): `0x${string}` {
  return `0x${high.toString(16).padStart(32, '0')}${low.toString(16).padStart(32, '0')}` as `0x${string}`;
}
function packPaymaster(paymaster: string, verificationGas: bigint, postOpGas: bigint): `0x${string}` {
  return `${paymaster.toLowerCase()}${verificationGas.toString(16).padStart(32, '0')}${postOpGas.toString(16).padStart(32, '0')}` as `0x${string}`;
}
function toRpcUserOp(op: any) {
  return {
    sender: op.sender, nonce: `0x${BigInt(op.nonce).toString(16)}`, initCode: op.initCode, callData: op.callData,
    accountGasLimits: op.accountGasLimits, preVerificationGas: `0x${BigInt(op.preVerificationGas).toString(16)}`, gasFees: op.gasFees,
    paymasterAndData: op.paymasterAndData, signature: op.signature,
  };
}
function prunePending(map: Record<string, PendingSmart>): Record<string, PendingSmart> {
  const now = Date.now();
  for (const key of Object.keys(map)) if (!map[key] || now - map[key].createdAt > PENDING_TTL) delete map[key];
  return map;
}
async function savePending(id: string, entry: PendingSmart): Promise<void> {
  const map = prunePending(await store.getSmartPending<PendingSmart>());
  map[id] = entry;
  await store.setSmartPending(map);
}
async function takePending(id: string): Promise<PendingSmart> {
  const map = prunePending(await store.getSmartPending<PendingSmart>());
  const entry = map[id];
  if (!entry) throw new AppError('WEBAUTHN_SESSION_EXPIRED', 'Passkey request expired. Please try again.');
  delete map[id];
  await store.setSmartPending(map);
  return entry;
}

async function bundlerRpc(bundlerUrl: string, method: string, params: unknown[]): Promise<any> {
  if (!bundlerUrl) throw new AppError('BUNDLER_NOT_CONFIGURED', 'Set a bundler URL before using smart accounts');
  let res: Response;
  try {
    res = await fetch(bundlerUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(30000) });
  } catch {
    throw new AppError('BUNDLER_UNREACHABLE', 'Could not reach the bundler endpoint');
  }
  const body = (await res.json().catch(() => null)) as { result?: any; error?: { code?: number; message?: string } } | null;
  if (!body) throw new AppError('BUNDLER_BAD_RESPONSE', 'Bundler returned an invalid response');
  if (body.error) throw new AppError('BUNDLER_ERROR', body.error.message ?? 'Bundler rejected the UserOperation');
  return body.result;
}

export async function preparePasskeyRegistration(rpId: string): Promise<{ requestId: string; options: WebAuthnCreationOptionsJSON }> {
  const requestId = randomHex(16);
  const challenge = randomB64(32);
  const userId = randomB64(16);
  await savePending(requestId, { type: 'passkey-registration', challenge, rpId, expectedOrigin: `chrome-extension://${rpId}`, createdAt: Date.now() });
  return {
    requestId,
    options: {
      rp: { name: 'QMS Wallet', id: rpId },
      user: { id: userId, name: `qms-${requestId.slice(0, 10)}`, displayName: 'QMS Smart Account' },
      challenge,
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
      authenticatorSelection: { residentKey: 'preferred', userVerification: 'preferred' },
      attestation: 'none',
      timeout: 120000,
    },
  };
}

export async function completePasskeyRegistration(deps: SmartDeps, rpId: string, requestId: string, credential: WebAuthnAttestationJSON, label?: string): Promise<{ account: SmartAccountRecord; state: SmartState }> {
  const pending = await takePending(requestId);
  if (pending.type !== 'passkey-registration') throw new AppError('WEBAUTHN_SESSION_INVALID', 'Unexpected passkey session');
  if (pending.rpId !== rpId) throw new AppError('WEBAUTHN_SESSION_INVALID', 'Passkey RP ID mismatch');
  const clientDataJSON = b64UrlDecode(credential.clientDataJSON);
  verifyCreationClientData(clientDataJSON, pending.challenge, pending.expectedOrigin);
  const parsed = parseAttestationObject(b64UrlDecode(credential.attestationObject));
  // Challenge + origin binding is checked above; the on-chain verifier enforces the challenge binding and P-256
  // signature. rpIdHash is not compared here because Chromium extension pages report it differently across versions.
  const verifierData = bytesToHex(concatBytes(parsed.x, parsed.y));
  const salt = randomHex(32);
  const address = getAddress(await readContract(deps.rpcUrl, QMS_M3.factory, FACTORY_ABI, 'getAddress', [QMS_M3.passkeyVerifier, verifierData, BigInt(salt)]));
  const account: SmartAccountRecord = {
    id: `passkey:${address.toLowerCase()}`, chainId: QMS_M3.chainId, address, kind: 'passkey',
    verifier: QMS_M3.passkeyVerifier, verifierData, salt, credentialId: b64UrlEncode(parsed.credentialId), rpId: pending.rpId,
    label: (label ?? '').trim().slice(0, 40) || 'Passkey account', createdAt: new Date().toISOString(),
    ...(deps.walletId ? { walletId: deps.walletId } : {}),
  };
  const accounts = (await store.getSmartAccounts()).filter((a) => a.id !== account.id);
  accounts.push(account);
  await store.setSmartAccounts(accounts);
  return { account, state: await getSmartState(deps) };
}

async function buildUserOp(deps: SmartDeps, account: SmartAccountRecord, to: string, valueWei: string): Promise<{ op: any; userOpHash: `0x${string}` }> {
  if (!isAddress(to)) throw new AppError('INVALID_ADDRESS', 'Invalid recipient address');
  if (!/^\d+$/.test(valueWei)) throw new AppError('INVALID_AMOUNT', 'Invalid amount');
  const toAddr = getAddress(to);
  const value = BigInt(valueWei);
  const fees = await quoteFees(deps.rpcUrl);
  const code = await rpc<string>(deps.rpcUrl, 'eth_getCode', [account.address, 'latest']);
  let initCode: `0x${string}` = '0x';
  if (account.kind === 'passkey') {
    if (code === '0x') {
      if (!account.salt) throw new AppError('SMART_ACCOUNT_CORRUPT', 'Missing passkey salt');
      initCode = concat([QMS_M3.factory, encodeFunctionData({ abi: FACTORY_ABI, functionName: 'createAccount', args: [account.verifier, account.verifierData, BigInt(account.salt)] }).slice(2) as `0x${string}`]) as `0x${string}`;
    }
  } else if (code === '0x') {
    throw new AppError('SMART_ACCOUNT_NOT_UPGRADED', 'Upgrade this EOA with EIP-7702 before sending smart-account transactions');
  }
  const nonce = await readContract(deps.rpcUrl, QMS_M3.entryPoint, ENTRY_ABI, 'getNonce', [account.address, 0n]);
  const callData = encodeFunctionData({ abi: SMART_ABI, functionName: 'execute', args: [toAddr, value, '0x'] });
  const verificationGas = account.kind === 'passkey' ? QMS_M3.verificationGasLimit : 300_000n;
  const op = {
    sender: account.address, nonce, initCode, callData,
    accountGasLimits: packU128Pair(verificationGas, QMS_M3.callGasLimit),
    preVerificationGas: QMS_M3.preVerificationGas,
    gasFees: packU128Pair(fees.priority, fees.maxFee),
    paymasterAndData: packPaymaster(QMS_M3.paymaster, QMS_M3.paymasterVerificationGasLimit, QMS_M3.paymasterPostOpGasLimit),
    signature: '0x',
  };
  const userOpHash = await readContract(deps.rpcUrl, QMS_M3.entryPoint, ENTRY_ABI, 'getUserOpHash', [op]);
  return { op, userOpHash: userOpHash as `0x${string}` };
}

async function submitToBundler(deps: SmartDeps, account: SmartAccountRecord, op: any, to: string, valueWei: string): Promise<SmartOpRecord> {
  const userOpHash = await bundlerRpc(deps.bundlerUrl, 'eth_sendUserOperation', [toRpcUserOp(op), QMS_M3.entryPoint]);
  const now = new Date().toISOString();
  const record: SmartOpRecord = {
    userOpHash: String(userOpHash).toLowerCase(), accountId: account.id, sender: account.address, chainId: QMS_M3.chainId,
    to: getAddress(to), valueWei, status: 'pending', createdAt: now, updatedAt: now,
  };
  const ops = (await store.getSmartOps()).filter((o) => o.userOpHash !== record.userOpHash);
  await store.setSmartOps([record, ...ops]);
  return record;
}

export async function preparePasskeyUserOp(deps: SmartDeps, params: { accountId: string; to: string; valueWei: string }) {
  const account = (await store.getSmartAccounts()).find((a) => a.id === params.accountId);
  if (!account || !accountInWallet(account, deps) || account.kind !== 'passkey' || !account.credentialId || !account.rpId) throw new AppError('SMART_ACCOUNT_NOT_FOUND', 'Passkey smart account was not found');
  if (!deps.bundlerUrl) throw new AppError('BUNDLER_NOT_CONFIGURED', 'Set a bundler URL before using smart accounts');
  const { op, userOpHash } = await buildUserOp(deps, account, params.to, params.valueWei);
  const requestId = randomHex(16);
  // Store the RPC (hex-quantity) form: chrome.storage.local cannot persist bigint fields reliably.
  await savePending(requestId, { type: 'passkey-userop', userOp: toRpcUserOp(op), userOpHash, accountId: account.id, to: params.to, valueWei: params.valueWei, createdAt: Date.now() });
  const challenge = b64UrlEncode(hexToBytes(userOpHash));
  return {
    requestId, userOpHash,
    options: { challenge, rpId: account.rpId, credentialId: account.credentialId, timeout: 120000 },
    summary: { from: account.address, to: getAddress(params.to), valueWei: params.valueWei, symbol: 'QMS' },
  };
}

export async function submitPasskeyUserOp(deps: SmartDeps, requestId: string, assertion: WebAuthnAssertionJSON): Promise<SmartOpRecord> {
  const pending = await takePending(requestId);
  if (pending.type !== 'passkey-userop') throw new AppError('WEBAUTHN_SESSION_INVALID', 'Unexpected passkey session');
  const account = (await store.getSmartAccounts()).find((a) => a.id === pending.accountId);
  if (!account || !accountInWallet(account, deps) || account.kind !== 'passkey' || !account.rpId || !account.credentialId) throw new AppError('SMART_ACCOUNT_NOT_FOUND', 'Passkey smart account was not found');
  if (b64UrlEncode(b64UrlDecode(assertion.rawId)) !== account.credentialId) throw new AppError('WEBAUTHN_CREDENTIAL_MISMATCH', 'Unexpected passkey credential');
  const clientDataJSON = b64UrlDecode(assertion.clientDataJSON);
  let client: { type?: string; challenge?: string; origin?: string };
  try { client = JSON.parse(new TextDecoder().decode(clientDataJSON)); } catch { throw new AppError('WEBAUTHN_BAD_ASSERTION', 'Invalid passkey assertion'); }
  if (client.type !== 'webauthn.get' || client.challenge !== b64UrlEncode(hexToBytes(pending.userOpHash)) || client.origin !== `chrome-extension://${account.rpId}`) {
    throw new AppError('WEBAUTHN_CHALLENGE_MISMATCH', 'Passkey assertion does not match this UserOperation');
  }
  const authData = b64UrlDecode(assertion.authenticatorData);
  if (authData.length < 37) throw new AppError('WEBAUTHN_BAD_ASSERTION', 'Invalid authenticator data');
  const { r, s } = parseDerSignature(b64UrlDecode(assertion.signature));
  const signature = encodeAbiParameters([{ type: 'bytes' }, { type: 'bytes' }, { type: 'bytes32' }, { type: 'bytes32' }], [bytesToHex(authData), bytesToHex(clientDataJSON), r, s]);
  const op = { ...pending.userOp, signature };
  return submitToBundler(deps, account, op, pending.to, pending.valueWei);
}

export async function sendEcdsaUserOp(deps: SmartDeps, keyring: Keyring, params: { accountId: string; to: string; valueWei: string }): Promise<SmartOpRecord> {
  const account = (await store.getSmartAccounts()).find((a) => a.id === params.accountId);
  if (!account || !accountInWallet(account, deps) || account.kind !== 'eoa7702' || account.eoaIndex === undefined) throw new AppError('SMART_ACCOUNT_NOT_FOUND', '7702 smart account was not found');
  if (!deps.bundlerUrl) throw new AppError('BUNDLER_NOT_CONFIGURED', 'Set a bundler URL before using smart accounts');
  const { op, userOpHash } = await buildUserOp(deps, account, params.to, params.valueWei);
  const signature = await keyring.signHash(account.eoaIndex, userOpHash);
  op.signature = signature;
  return submitToBundler(deps, account, op, params.to, params.valueWei);
}

async function waitReceiptAndFinality(rpcUrl: string, hash: string, timeoutMs = 240000): Promise<{ blockNumber: number; finalizedBlock: number }> {
  const start = Date.now();
  let receipt: any = null;
  while (Date.now() - start < timeoutMs) {
    receipt = await rpc<any>(rpcUrl, 'eth_getTransactionReceipt', [hash]);
    if (receipt) break;
    await new Promise((r) => setTimeout(r, 2500));
  }
  if (!receipt) throw new AppError('TX_TIMEOUT', 'Timed out waiting for the upgrade transaction receipt');
  if (receipt.status !== '0x1') throw new AppError('TX_REVERTED', 'EIP-7702 upgrade transaction reverted. Delegation may still have been applied; check account code before retrying.');
  const blockNumber = Number(hexToBigInt(receipt.blockNumber));
  while (Date.now() - start < timeoutMs) {
    const fin = await rpc<any>(rpcUrl, 'eth_getBlockByNumber', ['finalized', false]);
    const finalizedBlock = Number(hexToBigInt(fin.number));
    if (finalizedBlock >= blockNumber) return { blockNumber, finalizedBlock };
    await new Promise((r) => setTimeout(r, 2500));
  }
  throw new AppError('FINALITY_TIMEOUT', 'Upgrade transaction was included but not finalized yet');
}

export async function upgradeCurrentEoa(deps: SmartDeps, keyring: Keyring, accountIndex: number, owner: string): Promise<{ txHash: string; blockNumber: number; finalizedBlock: number; account: SmartAccountRecord; state: SmartState }> {
  const existing = (await store.getSmartAccounts()).find((a) => a.kind === 'eoa7702' && a.address.toLowerCase() === owner.toLowerCase());
  if (existing) throw new AppError('ALREADY_UPGRADED', 'This account is already an EIP-7702 smart account');
  const code = await rpc<string>(deps.rpcUrl, 'eth_getCode', [owner, 'latest']);
  if (code !== '0x') throw new AppError('UNSUPPORTED_EXISTING_CODE', 'This account already has code and cannot be upgraded by this flow');
  const nonce = Number(hexToBigInt(await rpc<string>(deps.rpcUrl, 'eth_getTransactionCount', [owner, 'latest'])));
  const fees = await quoteFees(deps.rpcUrl);
  const ownerData = encodeAbiParameters([{ type: 'address' }], [owner as `0x${string}`]);
  const data = encodeFunctionData({ abi: SMART_ABI, functionName: 'initialize', args: [QMS_M3.ecdsaVerifier, ownerData] });
  // EIP-7702: authorization list is processed after the sender nonce increment; self-authorization uses nonce + 1.
  const authorization = await keyring.signAuthorization(accountIndex, { chainId: QMS_M3.chainId, contractAddress: QMS_M3.smartAccountImplementation, nonce: nonce + 1 });
  const raw = await keyring.signTransaction(accountIndex, {
    type: 'eip7702', chainId: QMS_M3.chainId, nonce, maxFeePerGas: fees.maxFee, maxPriorityFeePerGas: fees.priority,
    gas: 200000n, to: owner, value: 0n, data, authorizationList: [authorization],
  });
  let txHash: string;
  try {
    txHash = await rpc<string>(deps.rpcUrl, 'eth_sendRawTransaction', [raw]);
  } catch (error) {
    throw new AppError('UPGRADE_BROADCAST_FAILED', error instanceof Error ? error.message : 'Broadcast failed');
  }
  const { blockNumber, finalizedBlock } = await waitReceiptAndFinality(deps.rpcUrl, txHash);
  const codeAfter = await rpc<string>(deps.rpcUrl, 'eth_getCode', [owner, 'latest']);
  const expected = `0xef0100${QMS_M3.smartAccountImplementation.slice(2).toLowerCase()}`;
  if (codeAfter.toLowerCase() !== expected) throw new AppError('UPGRADE_NOT_APPLIED', 'Delegation designator was not applied');
  const account: SmartAccountRecord = {
    id: `eoa7702:${owner.toLowerCase()}`, chainId: QMS_M3.chainId, address: getAddress(owner), kind: 'eoa7702',
    verifier: QMS_M3.ecdsaVerifier, verifierData: ownerData, eoaIndex: accountIndex, label: '7702 smart account', createdAt: new Date().toISOString(),
    ...(deps.walletId ? { walletId: deps.walletId } : {}),
  };
  const accounts = (await store.getSmartAccounts()).filter((a) => a.id !== account.id);
  accounts.push(account);
  await store.setSmartAccounts(accounts);
  return { txHash, blockNumber, finalizedBlock, account, state: await getSmartState(deps) };
}

async function refreshOps(deps: SmartDeps): Promise<SmartOpRecord[]> {
  const ops = await store.getSmartOps();
  let changed = false;
  const finalized = await rpc<any>(deps.rpcUrl, 'eth_getBlockByNumber', ['finalized', false]).catch(() => null);
  const finalizedBlock = finalized ? hexToBigInt(finalized.number) : null;
  const next = ops.map((o) => ({ ...o }));
  for (const op of next) {
    if (op.status !== 'pending' && op.status !== 'included') continue;
    if (!deps.bundlerUrl) continue;
    try {
      const rec = await bundlerRpc(deps.bundlerUrl, 'eth_getUserOperationReceipt', [op.userOpHash]);
      if (!rec) continue;
      const blockNumber = hexToBigInt(rec.receipt.blockNumber);
      const now = new Date().toISOString();
      const status: SmartOpRecord['status'] = rec.success === false ? 'failed' : finalizedBlock !== null && blockNumber <= finalizedBlock ? 'finalized' : 'included';
      if (op.status !== status || op.txHash !== rec.receipt.transactionHash) {
        op.status = status; op.txHash = rec.receipt.transactionHash; op.blockNumber = blockNumber.toString(); op.updatedAt = now; changed = true;
      }
    } catch { /* keep pending if bundler is temporarily unavailable */ }
  }
  if (changed) await store.setSmartOps(next);
  return next;
}

export async function getSmartState(deps: SmartDeps): Promise<SmartState> {
  const accounts = (await store.getSmartAccounts()).filter((account) => accountInWallet(account, deps));
  const accountIds = new Set(accounts.map((account) => account.id));
  const ops = (await refreshOps(deps)).filter((op) => accountIds.has(op.accountId));
  const balances: Record<string, string> = {};
  await Promise.all(accounts.map(async (a) => {
    try { balances[a.address] = hexToBigInt(await rpc<string>(deps.rpcUrl, 'eth_getBalance', [a.address, 'latest'])).toString(); } catch { /* omit balance */ }
  }));
  return { accounts, ops, balances, bundlerUrl: deps.bundlerUrl, entryPoint: QMS_M3.entryPoint, chainId: QMS_M3.chainId };
}

export { PENDING_TTL };
// Keep artifact imports referenced so bundlers retain the ABIs used by encodeFunctionData.
void PasskeyVerifierArtifact;
