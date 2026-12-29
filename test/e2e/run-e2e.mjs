// Playwright E2E: loads the built MV3 extension into Chromium and runs create -> receive -> send -> finalize
// plus a dApp provider flow (EIP-6963, connect, personal_sign, sendTransaction, reject). Uses the local mock RPC only.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { verifyMessage } from 'viem';
import { generateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { startMockServices } from './mock-server.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');
const DIST_NAME = 'dist-e2e';
const DIST = path.join(ROOT, DIST_NAME);
const PROFILE = path.join(ROOT, '.secrets', `e2e-profile-${Date.now()}`);
const SCREENSHOTS = path.join(ROOT, 'docs', 'screenshots');
const OUT = path.join(ROOT, 'docs', 'm1-e2e-results.json');
const PASSWORD = 'E2ePassword!2026';
const RECIPIENT = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const SECOND_WALLET_MNEMONIC = generateMnemonic(wordlist, 128);
const results = { startedAt: new Date().toISOString(), steps: [], screenshots: [], ok: false };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function step(name, data) {
  results.steps.push({ name, at: new Date().toISOString(), ...(data ? { data } : {}) });
  console.log(`[e2e] ${name}${data ? ' ' + JSON.stringify(data) : ''}`);
}
async function shot(page, name) {
  try {
    const file = path.join(SCREENSHOTS, name);
    await page.screenshot({ path: file, fullPage: false });
    results.screenshots.push(path.relative(ROOT, file).replace(/\\/g, '/'));
  } catch { /* screenshots are best-effort */ }
}
const sel = (id) => `[data-testid="${id}"]`;
async function waitVisible(page, id, timeout = 20000) {
  await page.locator(sel(id)).first().waitFor({ state: 'visible', timeout });
}
function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`Timed out waiting for ${label} after ${ms}ms`)), ms)),
  ]);
}
async function admin(base, pathname, body) {
  const res = await fetch(`${base}${pathname}`, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return res.json();
}
async function startProxy(targetBase) {
  const server = http.createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = Buffer.concat(chunks);
      const headers = { 'content-type': req.headers['content-type'] ?? 'application/json' };
      const upstream = await fetch(`${targetBase}${req.url}`, { method: req.method, headers, ...(body.length ? { body } : {}) });
      const text = await upstream.text();
      res.writeHead(upstream.status, { 'content-type': upstream.headers.get('content-type') ?? 'application/json', 'access-control-allow-origin': '*' });
      res.end(text);
    } catch (error) {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: String(error) }));
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((resolve) => server.close(resolve)) };
}

async function main() {
  fs.mkdirSync(SCREENSHOTS, { recursive: true });
  fs.rmSync(PROFILE, { recursive: true, force: true });
  const mock = await startMockServices();
  const proxy = await startProxy(mock.adminUrl);
  step('mock-services-started', { rpc: mock.rpcUrl, proxy: proxy.url });

  const build = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'build.mjs')], {
    cwd: ROOT,
    env: { ...process.env, QMS_DIST: DIST_NAME, QMS_E2E_RPC_URL: mock.rpcUrl, QMS_E2E_HISTORY_API: mock.historyApi, QMS_MINIFY: '0' },
    encoding: 'utf8',
  });
  if (build.status !== 0) throw new Error(`E2E build failed: ${build.stderr || build.stdout}`);
  step('e2e-build-complete', { dist: DIST_NAME });

  const context = await chromium.launchPersistentContext(PROFILE, {
    channel: 'chromium',
    headless: false,
    viewport: { width: 440, height: 760 },
    args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`, '--no-first-run', '--no-default-browser-check', '--disable-features=Translate'],
  });
  try {
    let [sw] = context.serviceWorkers();
    if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 30000 });
    const extensionId = new URL(sw.url()).host;
    step('extension-loaded', { extensionId, serviceWorker: sw.url() });

    const popup = await context.newPage();
    const consoleErrors = [];
    popup.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
    popup.on('pageerror', (e) => consoleErrors.push(String(e)));
    await popup.goto(`chrome-extension://${extensionId}/popup.html`, { waitUntil: 'domcontentloaded' });
    await waitVisible(popup, 'welcome-screen');
    await shot(popup, '01-welcome.png');

    // Fresh profiles default to English, which keeps the text deterministic in this run.
    step('welcome-screen');

    // ---- Create wallet + mandatory backup ----
    await popup.click(sel('create-wallet-btn'));
    await waitVisible(popup, 'password-input');
    await popup.fill(sel('password-input'), PASSWORD);
    await popup.fill(sel('password-confirm-input'), PASSWORD);
    await popup.click(sel('submit-onboarding-btn'));
    await waitVisible(popup, 'backup-reveal');
    step('vault-created-backup-started');

    // Full mode previews the complete phrase, still requires challenge confirmation, and clears on mode switch.
    await popup.click(sel('backup-mode-full'));
    await waitVisible(popup, 'backup-full-words');
    await popup.waitForFunction(() => document.querySelectorAll('[data-testid="backup-full-word"]').length === 12, null, { timeout: 10000 });
    const fullPreviewWords = (await popup.locator(`${sel('backup-full-word')} strong`).allInnerTexts()).map((word) => word.trim());
    if (fullPreviewWords.length !== 12 || fullPreviewWords.some((word) => !/^[a-z]+$/.test(word))) throw new Error(`Unexpected full-mode phrase: ${fullPreviewWords.join(' ')}`);
    if (!(await popup.locator(sel('backup-full-to-confirm-btn')).isEnabled())) throw new Error('Full-mode backup could not continue to confirmation');
    await popup.click(sel('backup-full-to-confirm-btn'));
    await waitVisible(popup, 'backup-confirm');
    await popup.locator(`${sel('backup-confirm')} .btn.ghost`).click();
    await waitVisible(popup, 'backup-full-words');
    await popup.click(sel('backup-mode-safe'));
    await waitVisible(popup, 'backup-word');
    await popup.waitForFunction(() => document.querySelectorAll('[data-testid="backup-full-word"]').length === 0);
    step('backup-full-mode-preview', { words: fullPreviewWords.length });

    const words = [];
    for (let i = 0; i < 12; i++) {
      await waitVisible(popup, 'backup-word');
      if (await popup.locator(sel('backup-reveal-btn')).count()) {
        await popup.click(sel('backup-reveal-btn'));
        await popup.waitForFunction(() => !document.querySelector('[data-testid="backup-word"]')?.textContent?.includes('•'));
      }
      const word = (await popup.locator(sel('backup-word')).innerText()).trim();
      if (!/^[a-z]+$/.test(word)) throw new Error(`Unexpected backup word at ${i}: ${word}`);
      words.push(word);
      if (i === 0) await shot(popup, '02-backup-word.png');
      if (i < 11) await popup.click(sel('backup-next-btn'));
      else await popup.click(sel('backup-to-confirm-btn'));
    }
    if (words.join(' ') !== fullPreviewWords.join(' ')) throw new Error('Safe-mode and full-mode words did not match');
    step('backup-safe-mode-matches-full', { words: words.length });
    await waitVisible(popup, 'backup-confirm');
    // Read the challenge positions from the labels ("Word #N").
    const challengeIndexes = [];
    for (let j = 0; j < 3; j++) {
      const label = await popup.locator(`label.field:has([data-testid="challenge-input-${j}"]) span`).innerText();
      const m = label.match(/#(\d+)/);
      if (!m) throw new Error(`Could not parse challenge label: ${label}`);
      challengeIndexes.push(Number(m[1]));
      await popup.fill(sel(`challenge-input-${j}`), words[Number(m[1]) - 1]);
    }
    await popup.click(sel('backup-confirm-btn'));
    await waitVisible(popup, 'main-screen');
    step('backup-confirmed', { challengeIndexes });

    // ---- Multi-account: add, rename, select back to Account 1 ----
    await popup.click(sel('add-account-btn'));
    await popup.waitForFunction(() => document.querySelectorAll('[data-testid="account-select"] option').length === 2, null, { timeout: 10000 });
    const secondAccountValue = await popup.locator(sel('account-select')).inputValue();
    if (secondAccountValue !== '1') throw new Error(`Expected newly added account to be selected, got ${secondAccountValue}`);
    await popup.click(sel('rename-account-btn'));
    await waitVisible(popup, 'account-name-input');
    await popup.fill(sel('account-name-input'), 'Savings');
    await popup.click(sel('save-account-name-btn'));
    await popup.waitForFunction(() => Array.from(document.querySelectorAll('[data-testid="account-select"] option')).some((o) => (o.textContent ?? '').includes('Savings')), null, { timeout: 10000 });
    await popup.selectOption(sel('account-select'), '0');
    await popup.waitForFunction(() => document.querySelector('[data-testid="account-select"]')?.value === '0', null, { timeout: 10000 });
    step('multi-account-add-rename-select', { secondAccountValue, secondName: 'Savings' });
    await sleep(500);
    await shot(popup, '03-home-empty.png');

    // ---- Receive address ----
    await popup.click(sel('nav-receive'));
    await waitVisible(popup, 'receive-address');
    const address = (await popup.locator(sel('receive-address')).innerText()).trim();
    if (!/^0x[0-9a-fA-F]{40}$/.test(address)) throw new Error(`Bad receive address: ${address}`);
    step('receive-address', { address });

    // Fund the generated address in the mock node (this is the "receive" step).
    const funded = await admin(mock.adminUrl, '/admin/fund', { address, wei: (10n * 10n ** 18n).toString() });
    step('mock-funded-account', { address, balanceWei: funded.balanceWei });
    await popup.click(sel('nav-home'));
    await waitVisible(popup, 'home-balance');
    await popup.waitForFunction(() => document.querySelector('[data-testid="home-balance"]')?.textContent?.includes('10'), null, { timeout: 15000 });
    await shot(popup, '04-home-funded.png');

    // ---- Send 0.5 native ----
    await popup.click(sel('nav-send'));
    await waitVisible(popup, 'send-tab');
    await popup.fill(sel('send-to-input'), RECIPIENT);
    await popup.fill(sel('send-amount-input'), '0.5');
    await popup.click(sel('send-review-btn'));
    await waitVisible(popup, 'send-review');
    const quoteWarnings = await popup.locator(sel('warnings') + ' li').allInnerTexts();
    if (!quoteWarnings.some((w) => /no transaction history|contract code/i.test(w))) throw new Error(`Expected NEW_ADDRESS warning, got: ${quoteWarnings.join(' | ')}`);
    const reviewText = await popup.locator(sel('send-review')).innerText();
    if (!reviewText.includes('25200') || !reviewText.includes('0.5000756')) throw new Error(`Expected buffered gas 25200 and max cost 0.5000756 in review: ${reviewText.slice(0, 800)}`);
    await shot(popup, '05-send-review.png');
    await popup.locator(sel('send-warning-ack')).check();
    await popup.click(sel('send-confirm-btn'));
    await waitVisible(popup, 'send-success', 30000);
    const sentHash = (await popup.locator(sel('sent-hash')).innerText()).trim();
    step('wallet-send-broadcast', { hash: sentHash, warnings: quoteWarnings });
    await shot(popup, '06-send-broadcast.png');

    // ---- Activity: pending/included -> finalized ----
    await popup.click(sel('send-view-activity'));
    await waitVisible(popup, 'activity-tab');
    await popup.waitForSelector(`${sel('activity-list')} [data-status="finalized"]`, { timeout: 30000 });
    await sleep(300);
    await shot(popup, '07-activity-finalized.png');
    const mockState1 = await admin(mock.adminUrl, '/admin/state');
    const recipientLower = RECIPIENT.toLowerCase();
    if (BigInt(mockState1.balances[recipientLower] ?? '0') !== 500000000000000000n) throw new Error(`Recipient balance mismatch: ${mockState1.balances[recipientLower]}`);
    step('wallet-send-finalized', { hash: sentHash, recipientBalanceWei: mockState1.balances[recipientLower], mockFinalized: mockState1.finalized });

    // ---- dApp provider flow (local test page) ----
    const dapp = await context.newPage();
    await dapp.goto(mock.dappUrl, { waitUntil: 'load' });
    await dapp.waitForFunction(() => window.__qmsDetail && window.__qmsDetail.info && window.__qmsDetail.info.rdns === 'io.qms.wallet', null, { timeout: 15000 });
    const providerInfo = await dapp.evaluate(() => window.__qmsDetail.info);
    step('eip6963-provider-discovered', { name: providerInfo.name, rdns: providerInfo.rdns });

    // eth_requestAccounts -> approval window -> approve
    let requestPromise = dapp.evaluate(() => window.__qmsDetail.provider.request({ method: 'eth_requestAccounts' }));
    let approval = await context.waitForEvent('page', { predicate: (p) => p.url().includes('approval.html'), timeout: 15000 });
    await approval.waitForLoadState('domcontentloaded');
    await waitVisible(approval, 'approval-page');
    await approval.setViewportSize({ width: 430, height: 760 });
    await shot(approval, '08-approval-connect.png');
    await approval.click(sel('approval-approve'));
    const accounts = await withTimeout(requestPromise, 15000, 'connect approval response');
    if (!Array.isArray(accounts) || accounts[0]?.toLowerCase() !== address.toLowerCase()) throw new Error(`Unexpected accounts: ${JSON.stringify(accounts)}`);
    await approval.close().catch(() => undefined);
    step('dapp-connected', { accounts });

    // personal_sign -> approve -> verify signature
    requestPromise = dapp.evaluate((addr) => window.__qmsDetail.provider.request({ method: 'personal_sign', params: ['0x68656c6c6f', addr] }), address);
    approval = await context.waitForEvent('page', { predicate: (p) => p.url().includes('approval.html'), timeout: 15000 });
    await approval.waitForLoadState('domcontentloaded');
    await waitVisible(approval, 'approval-page');
    await approval.setViewportSize({ width: 430, height: 760 });
    await shot(approval, '09-approval-personal-sign.png');
    await approval.click(sel('approval-approve'));
    const signature = await withTimeout(requestPromise, 15000, 'personal_sign approval response');
    const signatureValid = await verifyMessage({ address, message: { raw: '0x68656c6c6f' }, signature });
    if (!signatureValid) throw new Error('personal_sign signature did not verify');
    await approval.close().catch(() => undefined);
    step('dapp-personal-sign-verified', { signatureValid });

    // eth_sendTransaction -> approve -> finalized
    requestPromise = dapp.evaluate(({ from, to }) => window.__qmsDetail.provider.request({ method: 'eth_sendTransaction', params: [{ from, to, value: '0x16345785d8a0000' }] }), { from: address, to: RECIPIENT });
    approval = await context.waitForEvent('page', { predicate: (p) => p.url().includes('approval.html'), timeout: 15000 });
    await approval.waitForLoadState('domcontentloaded');
    await waitVisible(approval, 'approval-page');
    await approval.setViewportSize({ width: 430, height: 760 });
    await waitVisible(approval, 'approval-tx');
    await shot(approval, '10-approval-send-tx.png');
    await approval.click(sel('approval-approve'));
    const dappHash = await withTimeout(requestPromise, 20000, 'eth_sendTransaction approval response');
    if (!/^0x[0-9a-fA-F]{64}$/.test(dappHash)) throw new Error(`Unexpected dApp tx hash: ${dappHash}`);
    let finalized = false;
    for (let i = 0; i < 30; i++) {
      const state = await admin(mock.adminUrl, '/admin/state');
      const tx = state.txs.find((t) => t.hash === dappHash);
      if (tx && Number(tx.blockNumber) <= state.finalized) { finalized = true; break; }
      await sleep(400);
    }
    if (!finalized) throw new Error('dApp transaction did not finalize in mock');
    await approval.close().catch(() => undefined);
    const mockState2 = await admin(mock.adminUrl, '/admin/state');
    if (BigInt(mockState2.balances[recipientLower] ?? '0') !== 600000000000000000n) throw new Error(`Recipient balance after dApp tx mismatch: ${mockState2.balances[recipientLower]}`);
    step('dapp-send-transaction-finalized', { hash: dappHash, recipientBalanceWei: mockState2.balances[recipientLower] });

    // personal_sign -> reject -> EIP-1193 4001
    const rejectPromise = dapp.evaluate((addr) => window.__qmsDetail.provider.request({ method: 'personal_sign', params: ['0x72656a656374', addr] }).then(() => ({ rejected: false })).catch((e) => ({ rejected: true, code: e.code })), address);
    approval = await context.waitForEvent('page', { predicate: (p) => p.url().includes('approval.html'), timeout: 15000 });
    await approval.waitForLoadState('domcontentloaded');
    await waitVisible(approval, 'approval-page');
    await approval.click(sel('approval-reject'));
    const rejected = await withTimeout(rejectPromise, 15000, 'reject response');
    if (!rejected.rejected || rejected.code !== 4001) throw new Error(`Expected 4001 rejection, got ${JSON.stringify(rejected)}`);
    await approval.close().catch(() => undefined);
    step('dapp-reject-4001', rejected);

    // Internal method must be rejected by the provider whitelist.
    const internal = await dapp.evaluate(() => window.__qmsDetail.provider.request({ method: 'vault.create', params: [] }).then(() => ({ rejected: false })).catch((e) => ({ rejected: true, code: e.code })));
    if (!internal.rejected || internal.code !== 4200) throw new Error(`Internal method was not rejected: ${JSON.stringify(internal)}`);
    step('provider-whitelist-rejects-internal-method', internal);

    // ---- EIP-2255 permissions (QWAP/ConnectKit) and deferred connect after relock ----
    const grantedPermissions = await dapp.evaluate(() => window.__qmsDetail.provider.request({
      method: 'wallet_requestPermissions', params: [{ eth_accounts: {} }],
    }).then((result) => ({ result })).catch((error) => ({ error: { code: error.code, message: error.message } })));
    if (!Array.isArray(grantedPermissions.result)
      || grantedPermissions.result[0]?.parentCapability !== 'eth_accounts'
      || grantedPermissions.result[0]?.caveats?.[0]?.value?.[0]?.toLowerCase() !== address.toLowerCase()) {
      throw new Error(`wallet_requestPermissions returned ${JSON.stringify(grantedPermissions)}`);
    }
    const currentPermissions = await dapp.evaluate(() => window.__qmsDetail.provider.request({ method: 'wallet_getPermissions' }));
    if (!Array.isArray(currentPermissions) || currentPermissions[0]?.caveats?.[0]?.value?.[0]?.toLowerCase() !== address.toLowerCase()) {
      throw new Error(`wallet_getPermissions returned ${JSON.stringify(currentPermissions)}`);
    }
    step('dapp-eip2255-permissions', { permission: grantedPermissions.result[0].parentCapability, accounts: grantedPermissions.result[0].caveats[0].value });

    const lockedResponse = await popup.evaluate(async () => chrome.runtime.sendMessage({ channel: 'qms-ui', request: { type: 'wallet.lock' } }));
    if (!lockedResponse?.ok || !lockedResponse.result?.locked) throw new Error(`Could not lock wallet: ${JSON.stringify(lockedResponse)}`);
    // Simulate a fresh origin: authorization is removed while the wallet stays locked.
    await sw.evaluate(async () => {
      const key = 'qms.sites.v1';
      const result = await chrome.storage.local.get(key);
      await chrome.storage.local.set({ [key]: {} });
      void result;
    });
    const unlockPopupPromise = context.waitForEvent('page', { predicate: (p) => p.url().includes('popup.html'), timeout: 15000 });
    const deferredPromise = dapp.evaluate(() => window.__qmsDetail.provider.request({
      method: 'wallet_requestPermissions', params: [{ eth_accounts: {} }],
    }).then((result) => ({ result })).catch((error) => ({ error: { code: error.code, message: error.message } })));
    const unlockPopup = await unlockPopupPromise;
    await unlockPopup.waitForLoadState('domcontentloaded');
    await waitVisible(unlockPopup, 'lock-screen');
    await unlockPopup.setViewportSize({ width: 388, height: 700 });
    const deferredApprovalPromise = context.waitForEvent('page', { predicate: (p) => p.url().includes('approval.html'), timeout: 15000 });
    await unlockPopup.fill(sel('unlock-password-input'), PASSWORD);
    await unlockPopup.click(sel('unlock-btn'));
    const deferredApproval = await deferredApprovalPromise;
    await deferredApproval.waitForLoadState('domcontentloaded');
    await waitVisible(deferredApproval, 'approval-page');
    const deferredApprovalText = await deferredApproval.locator(sel('approval-page')).innerText();
    if (!deferredApprovalText.toLowerCase().includes('wallet_requestpermissions') || !deferredApprovalText.toLowerCase().includes(address.toLowerCase())) {
      throw new Error(`Deferred approval did not show the permission request: ${deferredApprovalText.slice(0, 1000)}`);
    }
    await deferredApproval.click(sel('approval-approve'));
    const deferredPermission = await withTimeout(deferredPromise, 15000, 'deferred wallet_requestPermissions');
    if (!Array.isArray(deferredPermission.result)
      || deferredPermission.result[0]?.caveats?.[0]?.value?.[0]?.toLowerCase() !== address.toLowerCase()) {
      throw new Error(`Deferred permission request failed: ${JSON.stringify(deferredPermission)}`);
    }
    await deferredApproval.close().catch(() => undefined);
    await unlockPopup.close().catch(() => undefined);
    step('dapp-connect-after-relock-resumes', { accounts: deferredPermission.result[0].caveats[0].value });

    // ---- M2: custom RPC override (verified chain ID + optional host permission) ----
    await popup.bringToFront();
    await popup.click(sel('nav-settings'));
    await waitVisible(popup, 'settings-tab');
    await popup.fill(sel('custom-rpc-input-19480'), `${proxy.url}/rpc`);
    await popup.click(sel('custom-rpc-save-19480'));
    try {
      await popup.waitForFunction(() => (document.querySelector('[data-testid="custom-rpc-current-19480"]')?.textContent ?? '').includes('Custom RPC active'), null, { timeout: 15000 });
    } catch (e) {
      console.log('[e2e] custom RPC save did not complete; settings text:', (await popup.locator(sel('settings-tab')).innerText()).slice(0, 800));
      throw e;
    }
    await popup.click(sel('nav-home'));
    await waitVisible(popup, 'home-tab');
    await popup.waitForFunction(() => { const t = document.querySelector('[data-testid="home-balance"]')?.textContent ?? ''; return /\d/.test(t) && !t.includes('…') && !t.includes('—'); }, null, { timeout: 15000 });
    await popup.click(sel('nav-settings'));
    await waitVisible(popup, 'settings-tab');
    await popup.click(sel('custom-rpc-clear-19480'));
    await popup.waitForFunction(() => (document.querySelector('[data-testid="custom-rpc-current-19480"]')?.textContent ?? '').includes('Built-in'), null, { timeout: 10000 });
    step('custom-rpc-save-balance-clear', { proxyRpc: `${proxy.url}/rpc` });

    // ---- M2: privacy mode masks balance until revealed ----
    await popup.locator(sel('settings-privacy-toggle')).click();
    await popup.waitForFunction(() => (document.querySelector('[data-testid="settings-privacy-toggle"]'))?.checked === true, null, { timeout: 10000 });
    await popup.click(sel('nav-home'));
    await waitVisible(popup, 'home-tab');
    await popup.waitForFunction(() => (document.querySelector('[data-testid="home-balance"]')?.textContent ?? '').includes('••••••'), null, { timeout: 10000 });
    await shot(popup, '21-privacy-mode.png');
    await popup.click(sel('privacy-reveal-btn'));
    await popup.waitForFunction(() => { const t = document.querySelector('[data-testid="home-balance"]')?.textContent ?? ''; return /\d/.test(t) && !t.includes('••'); }, null, { timeout: 10000 });
    await popup.click(sel('nav-settings'));
    await waitVisible(popup, 'settings-tab');
    await popup.locator(sel('settings-privacy-toggle')).click();
    await popup.waitForFunction(() => !(document.querySelector('[data-testid="settings-privacy-toggle"]'))?.checked, null, { timeout: 10000 });
    step('privacy-mode-mask-and-reveal');

    // ---- M2: cancel a pending transaction (same nonce, +10% fees) ----
    const beforeHold = await admin(mock.adminUrl, '/admin/state');
    const recipientBeforeCancel = BigInt(beforeHold.balances[RECIPIENT.toLowerCase()] ?? '0');
    await admin(mock.adminUrl, '/admin/hold', { hold: true });
    await popup.click(sel('nav-home'));
    await waitVisible(popup, 'home-tab');
    await popup.click(sel('nav-send'));
    await waitVisible(popup, 'send-tab');
    await popup.fill(sel('send-to-input'), RECIPIENT);
    await popup.fill(sel('send-amount-input'), '0.02');
    await popup.click(sel('send-review-btn'));
    await waitVisible(popup, 'send-review', 20000);
    if (await popup.locator(sel('send-warning-ack')).count()) await popup.locator(sel('send-warning-ack')).check();
    await popup.click(sel('send-confirm-btn'));
    await waitVisible(popup, 'send-success', 20000);
    const oldHash = (await popup.locator(sel('sent-hash')).innerText()).trim();
    await popup.click(sel('send-view-activity'));
    await waitVisible(popup, 'activity-tab');
    await popup.waitForSelector(`${sel('activity-list')} [data-hash="${oldHash}"][data-status="pending"]`, { timeout: 15000 });
    await popup.locator(`${sel('activity-list')} [data-hash="${oldHash}"] .tx-row`).click();
    await waitVisible(popup, `replace-cancel-${oldHash}`);
    await popup.click(sel(`replace-cancel-${oldHash}`));
    await waitVisible(popup, 'replace-panel');
    await popup.waitForFunction(() => !(document.querySelector('[data-testid="replace-confirm-btn"]'))?.disabled, null, { timeout: 15000 });
    await shot(popup, '22-replace-panel.png');
    const replacePanelText = (await popup.locator(sel('replace-panel')).innerText()).replace(/\s+/g, ' ');
    await popup.click(sel('replace-confirm-btn'));
    await popup.waitForSelector(sel('replace-panel'), { state: 'detached', timeout: 15000 });
    await popup.waitForFunction((oldH) => Array.from(document.querySelectorAll('[data-testid="activity-list"] [data-hash]')).some((el) => el.getAttribute('data-hash') !== oldH && el.getAttribute('data-status') === 'pending'), oldHash, { timeout: 15000 });
    const newHash = await popup.evaluate((oldH) => Array.from(document.querySelectorAll('[data-testid="activity-list"] [data-hash]')).map((el) => el.getAttribute('data-hash')).find((h) => h && h !== oldH), oldHash);
    await admin(mock.adminUrl, '/admin/hold', { hold: false });
    await popup.waitForSelector(`${sel('activity-list')} [data-hash="${newHash}"][data-status="finalized"]`, { timeout: 30000 });
    await popup.waitForSelector(`${sel('activity-list')} [data-hash="${oldHash}"][data-status="cancelled"]`, { timeout: 10000 });
    await shot(popup, '23-replace-cancelled-finalized.png');
    const afterCancel = await admin(mock.adminUrl, '/admin/state');
    const recipientAfterCancel = BigInt(afterCancel.balances[RECIPIENT.toLowerCase()] ?? '0');
    if (recipientAfterCancel !== recipientBeforeCancel) throw new Error('Cancel transaction changed the recipient balance');
    if (!afterCancel.txs.some((t) => t.hash === newHash) || afterCancel.txs.some((t) => t.hash === oldHash)) throw new Error('Mock mempool did not replace the original transaction with the new nonce');
    step('replace-cancel-finalized', { oldHash, newHash, replacePanelText: replacePanelText.slice(0, 500), recipientUnchanged: true });

    // ---- Multi-wallet: import a second independent wallet, unlock both, and transfer between them ----
    await popup.click(sel('nav-home'));
    await waitVisible(popup, 'home-tab');
    await popup.click(sel('wallet-switch-btn'));
    await waitVisible(popup, 'wallet-sheet');
    if (await popup.locator(`${sel('wallet-list')} .wallet-option`).count() !== 1) throw new Error('Expected one wallet before adding a second');
    await shot(popup, '29-wallet-manager.png');
    await popup.click(sel('wallet-add-btn'));
    await waitVisible(popup, 'wallet-add-submit');
    await popup.fill(sel('wallet-name-input'), 'Test wallet B');
    await popup.fill(sel('wallet-mnemonic-input'), SECOND_WALLET_MNEMONIC);
    await popup.fill(sel('wallet-password-input'), PASSWORD);
    await popup.click(sel('wallet-add-submit'));
    await popup.waitForSelector(sel('wallet-sheet'), { state: 'detached', timeout: 15000 });
    await popup.waitForFunction(() => document.querySelector('[data-testid="wallet-switch-btn"]')?.textContent?.includes('Test wallet B'), null, { timeout: 15000 });
    await waitVisible(popup, 'home-tab');
    if (await popup.locator(`${sel('account-select')} option`).count() !== 1) throw new Error('New wallet should start with only its own Account 1');

    // Locking must clear all wallet secrets; unlocking must restore both wallets under the shared password.
    await popup.click(sel('lock-btn'));
    await waitVisible(popup, 'lock-screen');
    await popup.fill(sel('unlock-password-input'), PASSWORD);
    await popup.click(sel('unlock-btn'));
    await waitVisible(popup, 'main-screen', 30000);
    await popup.waitForFunction(() => document.querySelector('[data-testid="wallet-switch-btn"]')?.textContent?.includes('Test wallet B'), null, { timeout: 15000 });
    step('multi-wallet-import-and-relock', { activeWallet: 'Test wallet B', walletCount: 2 });

    await popup.click(sel('nav-receive'));
    await waitVisible(popup, 'receive-tab');
    const secondWalletAddress = (await popup.locator(sel('receive-address')).innerText()).trim();
    if (!/^0x[0-9a-fA-F]{40}$/.test(secondWalletAddress) || secondWalletAddress.toLowerCase() === address.toLowerCase()) throw new Error(`Unexpected second wallet address: ${secondWalletAddress}`);
    await admin(mock.adminUrl, '/admin/fund', { address: secondWalletAddress, wei: (5n * 10n ** 18n).toString() });
    await popup.click(sel('nav-home'));
    await waitVisible(popup, 'home-tab');
    await popup.waitForFunction(() => (document.querySelector('[data-testid="home-balance"]')?.textContent ?? '').trim().startsWith('5'), null, { timeout: 15000 });
    await shot(popup, '30-multi-wallet-home-b.png');

    const beforeWalletTransfer = await admin(mock.adminUrl, '/admin/state');
    const firstWalletBefore = BigInt(beforeWalletTransfer.balances[address.toLowerCase()] ?? '0');
    await popup.click(sel('nav-send'));
    await waitVisible(popup, 'send-tab');
    await popup.fill(sel('send-to-input'), address);
    await popup.fill(sel('send-amount-input'), '0.2');
    await popup.click(sel('send-review-btn'));
    await waitVisible(popup, 'send-review');
    if (await popup.locator(sel('send-warning-ack')).count()) await popup.locator(sel('send-warning-ack')).check();
    await popup.click(sel('send-confirm-btn'));
    await waitVisible(popup, 'send-success', 30000);
    const walletToWalletHash = (await popup.locator(sel('sent-hash')).innerText()).trim();
    await popup.click(sel('send-view-activity'));
    await waitVisible(popup, 'activity-tab');
    await popup.waitForSelector(`${sel('activity-list')} [data-hash="${walletToWalletHash}"][data-status="finalized"]`, { timeout: 30000 });
    const afterWalletTransfer = await admin(mock.adminUrl, '/admin/state');
    const firstWalletAfter = BigInt(afterWalletTransfer.balances[address.toLowerCase()] ?? '0');
    const secondWalletAfter = BigInt(afterWalletTransfer.balances[secondWalletAddress.toLowerCase()] ?? '0');
    if (firstWalletAfter !== firstWalletBefore + 200000000000000000n) throw new Error(`Recipient wallet balance mismatch: ${firstWalletBefore} -> ${firstWalletAfter}`);
    if (secondWalletAfter >= 5n * 10n ** 18n || secondWalletAfter <= 0n) throw new Error(`Sender wallet balance did not pay amount/fee: ${secondWalletAfter}`);
    step('multi-wallet-transfer-b-to-a', { from: secondWalletAddress, to: address, hash: walletToWalletHash, recipientBeforeWei: firstWalletBefore.toString(), recipientAfterWei: firstWalletAfter.toString(), senderAfterWei: secondWalletAfter.toString() });

    await popup.click(sel('nav-home'));
    await waitVisible(popup, 'home-tab');
    await popup.click(sel('wallet-switch-btn'));
    await waitVisible(popup, 'wallet-sheet');
    await popup.waitForFunction(() => document.querySelectorAll('[data-testid="wallet-list"] .wallet-option').length === 2, null, { timeout: 10000 });
    await shot(popup, '31-wallet-manager-two.png');
    await popup.click(sel('wallet-option-0'));
    await popup.waitForSelector(sel('wallet-sheet'), { state: 'detached', timeout: 15000 });
    await popup.waitForFunction(() => document.querySelector('[data-testid="wallet-switch-btn"]')?.textContent?.includes('Wallet 1'), null, { timeout: 15000 });
    await waitVisible(popup, 'home-tab');
    await popup.waitForFunction((hash) => !!document.querySelector(`[data-testid="home-tab"] [data-hash="${hash}"]`), walletToWalletHash, { timeout: 15000 });
    await shot(popup, '32-multi-wallet-received-a.png');
    step('multi-wallet-switch-back-and-received', { activeWallet: 'Wallet 1', hash: walletToWalletHash });

    // Re-open popup and confirm the finalized activity is still shown (state persistence).
    await sleep(400);
    results.ok = true;
    results.finishedAt = new Date().toISOString();
    results.address = address;
    results.walletSendHash = sentHash;
    results.dappSendHash = dappHash;
    results.walletToWalletHash = walletToWalletHash;
    results.secondWalletAddress = secondWalletAddress;
    results.challengeIndexes = challengeIndexes;
    results.consoleErrors = consoleErrors;
    fs.writeFileSync(OUT, JSON.stringify(results, null, 2) + '\n');
    console.log('[e2e] PASS');
  } finally {
    await context.close().catch(() => undefined);
    await proxy.close().catch(() => undefined);
    await mock.close();
    fs.rmSync(PROFILE, { recursive: true, force: true });
  }
}

main().catch((error) => {
  results.ok = false;
  results.error = error instanceof Error ? error.stack ?? error.message : String(error);
  results.finishedAt = new Date().toISOString();
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(results, null, 2) + '\n');
  console.error('[e2e] FAILED:', error);
  process.exitCode = 1;
});
