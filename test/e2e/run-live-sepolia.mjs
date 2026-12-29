// Live Ethereum Sepolia acceptance using the production build (dist/) and real Sepolia RPC.
// Imports the test mnemonic from .secrets/sepolia-test-wallet.json into a fresh extension profile,
// sends 0.01 Sepolia ETH to a normal test address, and waits for explicit finality (~13 minutes).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { formatEther, parseEther } from 'viem';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');
const DIST = path.join(ROOT, 'dist');
const PROFILE = path.join(ROOT, '.secrets', `live-sepolia-profile-${Date.now()}`);
const SCREENSHOTS = path.join(ROOT, 'docs', 'screenshots');
const OUT = path.join(ROOT, 'docs', 'm1-live-sepolia-results.json');
const WALLET_FILE = path.join(ROOT, '.secrets', 'sepolia-test-wallet.json');
const PASSWORD = 'SepoliaLive!2026';
// 0x7099…79C8 is EIP-7702-delegated on Sepolia to code that reverts on plain ETH transfers;
// the wallet correctly refused to send (estimateGas reverted). Use the non-delegated burn address.
const RECIPIENT = '0x000000000000000000000000000000000000dEaD';
const RPC = 'https://ethereum-sepolia-rpc.publicnode.com';
const CHAIN_ID = 11155111;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sel = (id) => `[data-testid="${id}"]`;
const results = { startedAt: new Date().toISOString(), network: 'Ethereum Sepolia 11155111', steps: [], screenshots: [], ok: false };

function step(name, data) { results.steps.push({ name, at: new Date().toISOString(), ...(data ? { data } : {}) }); console.log(`[live-sepolia] ${name}${data ? ' ' + JSON.stringify(data) : ''}`); }
async function shot(page, name) { const file = path.join(SCREENSHOTS, name); await page.screenshot({ path: file, fullPage: false }); results.screenshots.push(`docs/screenshots/${name}`); }
async function waitVisible(page, id, timeout = 30000) { await page.locator(sel(id)).first().waitFor({ state: 'visible', timeout }); }
async function rpc(method, params = []) { const res = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }); const b = await res.json(); if (b.error) throw new Error(`${method}: ${b.error.message}`); return b.result; }

async function main() {
  fs.mkdirSync(SCREENSHOTS, { recursive: true });
  fs.rmSync(PROFILE, { recursive: true, force: true });
  const wallet = JSON.parse(fs.readFileSync(WALLET_FILE, 'utf8'));
  const expectedAddress = wallet.address;
  const startBalance = BigInt(await rpc('eth_getBalance', [expectedAddress, 'latest']));
  if (startBalance < parseEther('0.005')) throw new Error(`Sepolia test wallet balance too low: ${formatEther(startBalance)} ETH`);
  const chainIdHex = await rpc('eth_chainId');
  if (Number(BigInt(chainIdHex)) !== CHAIN_ID) throw new Error(`Unexpected Sepolia chain id: ${chainIdHex}`);

  const build = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'build.mjs')], { cwd: ROOT, env: { ...process.env, QMS_DIST: 'dist' }, encoding: 'utf8' });
  if (build.status !== 0) throw new Error(`build failed: ${build.stderr || build.stdout}`);
  const manifest = JSON.parse(fs.readFileSync(path.join(DIST, 'manifest.json'), 'utf8'));
  if (!manifest.host_permissions.includes('https://ethereum-sepolia-rpc.publicnode.com/*')) throw new Error('Production build missing Sepolia RPC host permission');
  step('production-build-ready', { startBalanceEth: formatEther(startBalance), expectedAddress });

  const context = await chromium.launchPersistentContext(PROFILE, {
    channel: 'chromium', headless: false, viewport: { width: 440, height: 760 },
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
    await shot(popup, '16-sepolia-welcome.png');

    // Import the funded test wallet (mnemonic is never logged; input is cleared by the UI after success).
    await popup.click(sel('import-wallet-btn'));
    await waitVisible(popup, 'mnemonic-input');
    await popup.fill(sel('mnemonic-input'), wallet.mnemonic);
    await popup.fill(sel('password-input'), PASSWORD);
    await popup.fill(sel('password-confirm-input'), PASSWORD);
    await popup.click(sel('submit-onboarding-btn'));
    await waitVisible(popup, 'main-screen', 30000);
    step('wallet-imported');

    await popup.click(sel('nav-receive'));
    await waitVisible(popup, 'receive-address');
    const importedAddress = (await popup.locator(sel('receive-address')).innerText()).trim();
    if (importedAddress.toLowerCase() !== expectedAddress.toLowerCase()) throw new Error(`Imported address mismatch: ${importedAddress} vs ${expectedAddress}`);
    step('imported-address-matches', { address: importedAddress });

    // Raise auto-lock to 60 minutes so the popup does not lock while Sepolia finality (~13 min) is pending.
    await popup.click(sel('nav-settings'));
    await waitVisible(popup, 'settings-tab');
    await popup.selectOption(sel('settings-autolock'), '60');
    await popup.click(sel('settings-save-btn'));
    await sleep(700);

    // Switch to Sepolia and verify real balance is displayed.
    await popup.click(sel('nav-home'));
    await waitVisible(popup, 'home-tab');
    await popup.selectOption(sel('chain-select'), String(CHAIN_ID));
    await popup.waitForFunction(() => /Sepolia/.test(document.querySelector('[data-testid="home-balance"]')?.parentElement?.textContent ?? '') && /0\.0?5/.test(document.querySelector('[data-testid="home-balance"]')?.textContent ?? ''), null, { timeout: 30000 });
    await sleep(2500);
    const homeText = (await popup.locator(sel('home-tab')).innerText()).replace(/\s+/g, ' ');
    const balanceText = (await popup.locator(sel('home-balance')).innerText()).replace(/\s+/g, ' ');
    await shot(popup, '17-sepolia-funded.png');
    step('sepolia-balance-visible', { selected: await popup.locator(sel('chain-select')).inputValue(), balanceText, homeText: homeText.slice(0, 500) });

    // Send 0.01 Sepolia ETH.
    await popup.click(sel('nav-send'));
    await waitVisible(popup, 'send-tab');
    await popup.fill(sel('send-to-input'), RECIPIENT);
    await popup.fill(sel('send-amount-input'), '0.01');
    await popup.click(sel('send-review-btn'));
    await waitVisible(popup, 'send-review', 30000);
    const warnings = await popup.locator(sel('warnings') + ' li').allInnerTexts();
    await shot(popup, '18-sepolia-send-review.png');
    if (await popup.locator(sel('send-warning-ack')).count()) await popup.locator(sel('send-warning-ack')).check();
    await popup.click(sel('send-confirm-btn'));
    await waitVisible(popup, 'send-success', 30000);
    const hash = (await popup.locator(sel('sent-hash')).innerText()).trim();
    if (!/^0x[0-9a-fA-F]{64}$/.test(hash)) throw new Error(`Bad Sepolia tx hash: ${hash}`);
    step('sepolia-send-broadcast', { hash, warnings });
    await shot(popup, '19-sepolia-broadcast.png');

    // Wait for the UI local record for THIS hash to reach finalized. Sepolia finality is ~2 epochs (~13 min).
    await popup.click(sel('send-view-activity'));
    await waitVisible(popup, 'activity-tab');
    await popup.waitForSelector(`${sel('activity-list')} [data-hash="${hash}"][data-status="finalized"]`, { timeout: 1_500_000 });
    await sleep(500);
    await shot(popup, '20-sepolia-activity-finalized.png');
    step('sepolia-ui-finalized', { hash });

    // Independent RPC verification (with short retries for load-balanced RPCs).
    let receipt = null;
    for (let i = 0; i < 20 && !receipt; i++) { receipt = await rpc('eth_getTransactionReceipt', [hash]); if (!receipt) await sleep(1500); }
    if (!receipt) throw new Error(`Sepolia receipt unavailable for ${hash}`);
    let fin = null;
    let finalized = false;
    for (let i = 0; i < 30 && !finalized; i++) { fin = await rpc('eth_getBlockByNumber', ['finalized', false]); finalized = BigInt(fin.number) >= BigInt(receipt.blockNumber); if (!finalized) await sleep(2000); }
    if (!finalized || receipt.status !== '0x1') throw new Error(`Sepolia tx not successful/finalized: status=${receipt.status} finalized=${finalized}`);
    const endBalance = BigInt(await rpc('eth_getBalance', [expectedAddress, 'latest']));
    const recipientBalance = BigInt(await rpc('eth_getBalance', [RECIPIENT, 'latest']));
    step('sepolia-rpc-finalized', { hash, block: Number(BigInt(receipt.blockNumber)), finalizedBlock: Number(BigInt(fin.number)), status: receipt.status, gasUsed: Number(BigInt(receipt.gasUsed)), effectiveGasPrice: receipt.effectiveGasPrice, startBalanceEth: formatEther(startBalance), endBalanceEth: formatEther(endBalance), recipientBalanceWei: recipientBalance.toString() });

    results.ok = true;
    results.finishedAt = new Date().toISOString();
    results.address = importedAddress;
    results.sendHash = hash;
    results.explorerUrl = `https://sepolia.etherscan.io/tx/${hash}`;
    results.blockNumber = Number(BigInt(receipt.blockNumber));
    results.finalizedBlock = Number(BigInt(fin.number));
    results.gasUsed = Number(BigInt(receipt.gasUsed));
    results.effectiveGasPrice = receipt.effectiveGasPrice;
    results.startBalanceEth = formatEther(startBalance);
    results.endBalanceEth = formatEther(endBalance);
    results.recipientBalanceWei = recipientBalance.toString();
    results.warnings = warnings;
    results.consoleErrors = consoleErrors;
    fs.writeFileSync(OUT, JSON.stringify(results, null, 2) + '\n');
    console.log('[live-sepolia] PASS');
  } finally {
    await context.close().catch(() => undefined);
    fs.rmSync(PROFILE, { recursive: true, force: true });
  }
}

main().catch((error) => {
  results.ok = false;
  results.error = error instanceof Error ? error.stack ?? error.message : String(error);
  results.finishedAt = new Date().toISOString();
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(results, null, 2) + '\n');
  console.error('[live-sepolia] FAILED:', error);
  process.exitCode = 1;
});
