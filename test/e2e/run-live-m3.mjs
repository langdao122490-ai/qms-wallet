// Live M3 extension E2E on QMS Testnet:
//  - import a fresh seed wallet, fund it from the probe account
//  - create a real WebAuthn Passkey (Chromium virtual authenticator) -> counterfactual smart account
//  - fund the smart account, send a Paymaster-sponsored transfer with a WebAuthn assertion
//  - upgrade the selected EOA via EIP-7702, then send a Paymaster-sponsored transfer from the original address
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { generateMnemonic, mnemonicToSeedSync } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { HDKey } from '@scure/bip32';
import { bytesToHex, encodeFunctionData, formatEther, parseEther } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { createBundler } from '../../packages/bundler/bundler.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');
const DIST_NAME = 'dist-m3';
const DIST = path.join(ROOT, DIST_NAME);
const PROFILE = path.join(ROOT, '.secrets', `live-m3-profile-${Date.now()}`);
const SCREENSHOTS = path.join(ROOT, 'docs', 'screenshots');
const OUT = path.join(ROOT, 'docs', 'm3-live-extension-results.json');
const PASSWORD = 'M3Live!2026';
const RPC = 'https://rpc.testnet.qms.finance';
const CHAIN_ID = 19480;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sel = (id) => `[data-testid="${id}"]`;
const results = { startedAt: new Date().toISOString(), network: 'QMS Testnet', chainId: CHAIN_ID, steps: [], screenshots: [], ok: false };
function step(name, data) { results.steps.push({ name, at: new Date().toISOString(), ...(data ? { data } : {}) }); console.log(`[live-m3] ${name}${data ? ' ' + JSON.stringify(data) : ''}`); }
async function shot(page, name) { const file = path.join(SCREENSHOTS, name); await page.screenshot({ path: file, fullPage: false }); results.screenshots.push(`docs/screenshots/${name}`); }
async function waitVisible(page, id, timeout = 30000) { await page.locator(sel(id)).first().waitFor({ state: 'visible', timeout }); }
let rpcId = 1;
async function rpc(method, params = [], timeoutMs = 30000) {
  let lastError;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const res = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: rpcId++, method, params }), signal: AbortSignal.timeout(timeoutMs) });
      const body = await res.json();
      if (body.error) { const e = new Error(`${method}: ${body.error.message}`); e.rpc = true; throw e; }
      return body.result;
    } catch (e) {
      lastError = e;
      if (e.rpc) throw e;
      await sleep(1500 * (attempt + 1));
    }
  }
  throw lastError;
}
const toBig = (v) => (v == null || v === '0x' ? 0n : BigInt(v));
const q = (v) => `0x${BigInt(v).toString(16)}`;
function nextBaseOf(b) {
  const base = toBig(b.baseFeePerGas), used = toBig(b.gasUsed), limit = toBig(b.gasLimit), target = limit / 2n;
  if (used === target) return base;
  if (used > target) return base + (base * (used - target)) / target / 8n;
  const d = (base * (target - used)) / target / 8n;
  return base > d ? base - d : 0n;
}
const probe = privateKeyToAccount(JSON.parse(fs.readFileSync(path.join(ROOT, '.secrets', 'm0-probe-wallet.json'), 'utf8')).privateKey);
async function sendFromProbe(to, valueWei) {
  const latest = await rpc('eth_getBlockByNumber', ['latest', false]);
  const next = nextBaseOf(latest);
  let priority = toBig(await rpc('eth_maxPriorityFeePerGas'));
  if (priority === 0n) priority = 1_000_000_000n;
  const maxFee = 2n * next + priority;
  const nonce = Number(toBig(await rpc('eth_getTransactionCount', [probe.address, 'pending'])));
  const est = toBig(await rpc('eth_estimateGas', [{ from: probe.address, to, value: q(valueWei) }, 'latest']));
  const gas = (est * 12000n + 9999n) / 10000n;
  const raw = await probe.signTransaction({ type: 'eip1559', chainId: CHAIN_ID, nonce, maxFeePerGas: maxFee, maxPriorityFeePerGas: priority, gas, to, value: valueWei });
  const hash = await rpc('eth_sendRawTransaction', [raw]);
  for (let i = 0; i < 80; i++) {
    const rc = await rpc('eth_getTransactionReceipt', [hash]);
    if (rc) {
      if (rc.status !== '0x1') throw new Error(`probe funding reverted ${hash}`);
      return { hash, blockNumber: Number(toBig(rc.blockNumber)) };
    }
    await sleep(2000);
  }
  throw new Error(`probe funding timeout ${hash}`);
}

async function main() {
  fs.mkdirSync(SCREENSHOTS, { recursive: true });
  fs.rmSync(PROFILE, { recursive: true, force: true });
  const deployment = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs', 'm3-deployment.json'), 'utf8'));
  const bundlerWallet = JSON.parse(fs.readFileSync(path.join(ROOT, '.secrets', 'm3-bundler-wallet.json'), 'utf8'));
  const bundler = await createBundler({ rpcUrl: RPC, bundlerPrivateKey: bundlerWallet.privateKey, entryPoint: deployment.contracts.EntryPoint.address, port: 0 });
  step('bundler-started', { url: bundler.url, beneficiary: bundler.address });
  const build = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'build.mjs')], {
    cwd: ROOT, encoding: 'utf8',
    env: { ...process.env, QMS_DIST: DIST_NAME, QMS_M3_BUNDLER_URL: bundler.url, QMS_ALLOW_LOCALHOST: '1', QMS_MINIFY: '0' },
  });
  if (build.status !== 0) throw new Error(`M3 build failed: ${build.stderr || build.stdout}`);
  const manifest = JSON.parse(fs.readFileSync(path.join(DIST, 'manifest.json'), 'utf8'));
  if (!manifest.host_permissions.includes('http://127.0.0.1/*')) throw new Error('M3 E2E build missing localhost host permission');
  step('m3-build-ready', { hostPermissions: manifest.host_permissions, bundler: bundler.url });

  // Fresh test wallet generated in memory (never logged).
  const mnemonic = generateMnemonic(wordlist, 128);
  const seed = mnemonicToSeedSync(mnemonic);
  const child = HDKey.fromMasterSeed(seed).derive("m/44'/60'/0'/0/0");
  const eoa = privateKeyToAccount(bytesToHex(child.privateKey));
  results.eoaAddress = eoa.address;
  const recipientPasskey = privateKeyToAccount(bytesToHex(crypto.randomBytes(32))).address;
  const recipient7702 = privateKeyToAccount(bytesToHex(crypto.randomBytes(32))).address;
  results.recipients = { passkey: recipientPasskey, eip7702: recipient7702 };

  const context = await chromium.launchPersistentContext(PROFILE, {
    channel: 'chromium', headless: false, viewport: { width: 440, height: 780 },
    args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`, '--no-first-run', '--no-default-browser-check'],
  });
  try {
    let [sw] = context.serviceWorkers();
    if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 30000 });
    const extensionId = new URL(sw.url()).host;
    const popup = await context.newPage();
    const consoleErrors = [];
    popup.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
    popup.on('pageerror', (e) => consoleErrors.push(String(e)));
    await popup.goto(`chrome-extension://${extensionId}/popup.html`, { waitUntil: 'domcontentloaded' });
    await waitVisible(popup, 'welcome-screen');
    await popup.click(sel('language-toggle'));
    await sleep(400);

    // Import the fresh seed wallet.
    await popup.click(sel('import-wallet-btn'));
    await waitVisible(popup, 'mnemonic-input');
    await popup.fill(sel('mnemonic-input'), mnemonic);
    await popup.fill(sel('password-input'), PASSWORD);
    await popup.fill(sel('password-confirm-input'), PASSWORD);
    await popup.click(sel('submit-onboarding-btn'));
    await waitVisible(popup, 'main-screen', 30000);
    await popup.click(sel('nav-receive'));
    await waitVisible(popup, 'receive-address');
    const imported = (await popup.locator(sel('receive-address')).innerText()).trim();
    if (imported.toLowerCase() !== eoa.address.toLowerCase()) throw new Error('Imported EOA address mismatch');
    step('wallet-imported', { address: eoa.address });

    // Fund the EOA from the probe account and verify display.
    const fundEoa = await sendFromProbe(eoa.address, parseEther('0.05'));
    step('eoa-funded', fundEoa);
    await popup.click(sel('nav-home'));
    await waitVisible(popup, 'home-tab');
    await popup.waitForFunction(() => /0\.05/.test(document.querySelector('[data-testid="home-balance"]')?.textContent ?? ''), null, { timeout: 20000 });

    // Virtual WebAuthn authenticator for the extension page.
    const cdp = await context.newCDPSession(popup);
    await cdp.send('WebAuthn.enable');
    const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
      options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
    });
    step('virtual-authenticator-added', { authenticatorId });

    await popup.click(sel('nav-smart'));
    await waitVisible(popup, 'smart-tab');
    await popup.waitForFunction(() => { const t = document.querySelector('[data-testid="smart-bundler-current"]')?.textContent?.trim(); return !!t && t !== '—'; }, null, { timeout: 15000 });
    const bundlerHost = (await popup.locator(sel('smart-bundler-current')).innerText()).trim();
    if (!bundlerHost || bundlerHost === '—') throw new Error('Default bundler URL was not present in the M3 build');
    step('smart-tab-opened', { bundlerHost });
    await shot(popup, '24-m3-smart-tab.png');

    // Create a passkey smart account through real navigator.credentials.create.
    await popup.click(sel('create-passkey-btn'));
    try {
      await waitVisible(popup, 'smart-selected-address', 30000);
    } catch (e) {
      console.log('[live-m3] passkey creation failed; smart tab text:', (await popup.locator(sel('smart-tab')).innerText()).slice(0, 900));
      throw e;
    }
    const selectedText = (await popup.locator(sel('smart-selected-address')).innerText()).trim();
    const passkeyAddress = selectedText.split(' ')[0];
    if (!/^0x[0-9a-fA-F]{40}$/.test(passkeyAddress)) throw new Error(`Bad passkey account address: ${selectedText}`);
    const passkeyAccountId = await popup.locator(sel('smart-account-select')).inputValue();
    step('passkey-smart-account-created', { address: passkeyAddress, accountId: passkeyAccountId });
    await shot(popup, '25-m3-passkey-account-created.png');

    // Fund the passkey account and send a sponsored 0.01 QMS transfer using a WebAuthn assertion.
    const fundPasskey = await sendFromProbe(passkeyAddress, parseEther('0.01'));
    step('passkey-account-funded', fundPasskey);
    await popup.click(sel('smart-ops-section') + ' .link-btn'); // refresh state (balance)
    await popup.waitForFunction((addr) => (document.querySelector('[data-testid="smart-selected-address"]')?.textContent ?? '').includes(addr) && /0\.01/.test(document.querySelector('[data-testid="smart-selected-address"]')?.textContent ?? ''), passkeyAddress, { timeout: 20000 });
    await popup.fill(sel('smart-to-input'), recipientPasskey);
    await popup.fill(sel('smart-amount-input'), '0.01');
    await popup.click(sel('smart-send-btn'));
    let passkeyOpHash = null;
    for (let i = 0; i < 80; i++) {
      const row = popup.locator(`${sel('smart-ops-list')} [data-status="finalized"], ${sel('smart-ops-list')} [data-status="failed"]`).first();
      if (await row.count()) {
        const status = await row.getAttribute('data-status');
        passkeyOpHash = await row.getAttribute('data-userop-hash');
        if (status !== 'finalized') throw new Error(`Passkey UserOp ended as ${status}`);
        break;
      }
      const errText = await popup.locator(sel('smart-error')).allInnerTexts();
      if (errText.length) throw new Error(`Smart tab error: ${errText.join(' | ')}`);
      await sleep(2500);
    }
    if (!passkeyOpHash) throw new Error('Passkey UserOp was not finalized in time');
    const opRow = popup.locator(`[data-userop-hash="${passkeyOpHash}"]`);
    const opText = (await opRow.innerText()).replace(/\s+/g, ' ');
    const txMatch = opText.match(/0x[0-9a-fA-F]{64}/);
    const passkeyUserOpTx = txMatch ? txMatch[0] : null;
    const recPasskeyBal = toBig(await rpc('eth_getBalance', [recipientPasskey, 'latest']));
    const acctPasskeyBal = toBig(await rpc('eth_getBalance', [passkeyAddress, 'latest']));
    if (recPasskeyBal !== parseEther('0.01') || acctPasskeyBal !== 0n) throw new Error(`Passkey sponsored transfer verification failed: recipient=${recPasskeyBal} account=${acctPasskeyBal}`);
    step('passkey-userop-finalized', { userOpHash: passkeyOpHash, txHash: passkeyUserOpTx, recipientBalanceWei: recPasskeyBal.toString(), accountBalanceWei: acctPasskeyBal.toString() });
    await shot(popup, '26-m3-passkey-sponsored-finalized.png');

    // Upgrade the current EOA via EIP-7702, then send a sponsored transfer from the original address.
    await waitVisible(popup, 'upgrade-7702-btn');
    await popup.click(sel('upgrade-7702-btn'));
    try {
      await waitVisible(popup, 'smart-eoa-upgraded', 300000);
    } catch (e) {
      console.log('[live-m3] 7702 upgrade failed; smart tab text:', (await popup.locator(sel('smart-tab')).innerText()).slice(0, 1200));
      throw e;
    }
    const upgradedText = (await popup.locator(sel('smart-eoa-upgraded')).innerText()).trim();
    const upgradedSelected = (await popup.locator(sel('smart-selected-address')).innerText()).trim();
    if (!upgradedSelected.toLowerCase().includes(eoa.address.toLowerCase())) throw new Error(`7702 account not selected after upgrade: ${upgradedSelected}`);
    const eoaCode = await rpc('eth_getCode', [eoa.address, 'latest']);
    if (!eoaCode.toLowerCase().startsWith('0xef0100')) throw new Error(`EOA code is not a delegation designator: ${eoaCode}`);
    const notice7702 = await popup.locator(sel('smart-notice')).innerText().catch(() => '');
    step('eoa-7702-upgraded', { address: eoa.address, code: eoaCode, notice: upgradedText, noticeText: notice7702, selected: upgradedSelected });
    await shot(popup, '27-m3-7702-upgraded.png');

    await popup.fill(sel('smart-to-input'), recipient7702);
    await popup.fill(sel('smart-amount-input'), '0.02');
    await popup.click(sel('smart-send-btn'));
    let ecdsaOpHash = null;
    for (let i = 0; i < 80; i++) {
      const rows = popup.locator(`${sel('smart-ops-list')} [data-userop-hash]`);
      const count = await rows.count();
      for (let j = 0; j < count; j++) {
        const row = rows.nth(j);
        const h = await row.getAttribute('data-userop-hash');
        const st = await row.getAttribute('data-status');
        if (h && h !== passkeyOpHash && (st === 'finalized' || st === 'failed')) {
          if (st !== 'finalized') throw new Error(`7702 UserOp ended as ${st}`);
          ecdsaOpHash = h;
        }
      }
      if (ecdsaOpHash) break;
      const errText = await popup.locator(sel('smart-error')).allInnerTexts();
      if (errText.length) throw new Error(`Smart tab error: ${errText.join(' | ')}`);
      await sleep(2500);
    }
    if (!ecdsaOpHash) throw new Error('7702 UserOp was not finalized in time');
    const ecdsaRow = popup.locator(`[data-userop-hash="${ecdsaOpHash}"]`);
    const ecdsaText = (await ecdsaRow.innerText()).replace(/\s+/g, ' ');
    const tx2 = ecdsaText.match(/0x[0-9a-fA-F]{64}/);
    const rec7702Bal = toBig(await rpc('eth_getBalance', [recipient7702, 'latest']));
    const ownerBalAfter = toBig(await rpc('eth_getBalance', [eoa.address, 'latest']));
    if (rec7702Bal !== parseEther('0.02')) throw new Error(`7702 recipient balance mismatch: ${rec7702Bal}`);
    // Owner paid the 0.02 transfer + one-time upgrade tx gas (~0.000013 QMS), but NOT the UserOp gas (sponsored).
    if (ownerBalAfter >= parseEther('0.03') || ownerBalAfter < parseEther('0.0299')) throw new Error(`Unexpected owner balance after 7702 sponsored transfer: ${formatEther(ownerBalAfter)}`);
    step('eoa-7702-sponsored-transfer-finalized', { userOpHash: ecdsaOpHash, txHash: tx2 ? tx2[0] : null, recipientBalanceWei: rec7702Bal.toString(), ownerBalanceAfter: formatEther(ownerBalAfter) });
    await shot(popup, '28-m3-7702-sponsored-finalized.png');

    results.ok = true;
    results.finishedAt = new Date().toISOString();
    results.extensionId = extensionId;
    results.passkey = { account: passkeyAddress, userOpHash: passkeyOpHash, txHash: passkeyUserOpTx, recipient: recipientPasskey, recipientBalanceWei: recPasskeyBal.toString(), accountBalanceAfterWei: acctPasskeyBal.toString() };
    results.eip7702 = { address: eoa.address, code: eoaCode, userOpHash: ecdsaOpHash, txHash: tx2 ? tx2[0] : null, recipient: recipient7702, recipientBalanceWei: rec7702Bal.toString(), ownerBalanceAfterWei: ownerBalAfter.toString(), ownerBalanceAfter: formatEther(ownerBalAfter) };
    results.consoleErrors = consoleErrors;
    fs.writeFileSync(OUT, JSON.stringify(results, null, 2) + '\n');
    console.log('[live-m3] PASS');
  } finally {
    await context.close().catch(() => undefined);
    await bundler.close().catch(() => undefined);
    fs.rmSync(PROFILE, { recursive: true, force: true });
  }
}

main().catch((error) => {
  results.ok = false;
  results.error = error instanceof Error ? error.stack ?? error.message : String(error);
  results.finishedAt = new Date().toISOString();
  fs.writeFileSync(OUT, JSON.stringify(results, null, 2) + '\n');
  console.error('[live-m3] FAILED', error);
  process.exitCode = 1;
});
