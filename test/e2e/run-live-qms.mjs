// Live QMS Testnet acceptance using the real production build (dist/) and real RPC/QMSScan.
// Testnet only: the M0 probe wallet (funded manually from the official faucet) sends 0.3 QMS to a fresh
// extension-generated wallet; the extension then sends 0.05 QMS back and waits for finalized.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { formatEther, parseEther } from 'viem';
import { fundFromProbe } from '../../scripts/fund-test-wallet.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');
const DIST = path.join(ROOT, 'dist');
const PROFILE = path.join(ROOT, '.secrets', `live-qms-profile-${Date.now()}`);
const SCREENSHOTS = path.join(ROOT, 'docs', 'screenshots');
const OUT = path.join(ROOT, 'docs', 'm1-live-qms-results.json');
const PASSWORD = 'LiveQms!2026';
const PROBE = '0xC9C35C7bE2559C085640Bb21f5BB60e87cF4750D';
// The M0 probe EOA is EIP-7702-delegated to M0Probe (no receive/fallback), so plain transfers to it revert.
// Use a normal, non-delegated test address as the recipient instead.
const RECIPIENT = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const RPC = 'https://rpc.testnet.qms.finance';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sel = (id) => `[data-testid="${id}"]`;
const results = { startedAt: new Date().toISOString(), network: 'QMS Testnet 19480', steps: [], screenshots: [], ok: false };

function step(name, data) { results.steps.push({ name, at: new Date().toISOString(), ...(data ? { data } : {}) }); console.log(`[live-qms] ${name}${data ? ' ' + JSON.stringify(data) : ''}`); }
async function shot(page, name) { const file = path.join(SCREENSHOTS, name); await page.screenshot({ path: file, fullPage: false }); results.screenshots.push(`docs/screenshots/${name}`); }
async function waitVisible(page, id, timeout = 30000) { await page.locator(sel(id)).first().waitFor({ state: 'visible', timeout }); }
async function rpc(method, params = []) { const res = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }); const b = await res.json(); if (b.error) throw new Error(`${method}: ${b.error.message}`); return b.result; }

async function main() {
  fs.mkdirSync(SCREENSHOTS, { recursive: true });
  fs.rmSync(PROFILE, { recursive: true, force: true });
  const build = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'build.mjs')], { cwd: ROOT, env: { ...process.env, QMS_DIST: 'dist' }, encoding: 'utf8' });
  if (build.status !== 0) throw new Error(`build failed: ${build.stderr || build.stdout}`);
  const manifest = JSON.parse(fs.readFileSync(path.join(DIST, 'manifest.json'), 'utf8'));
  if (!manifest.host_permissions.includes('https://rpc.testnet.qms.finance/*')) throw new Error('Production build does not target real QMS RPC');

  const probeBalance = BigInt(await rpc('eth_getBalance', [PROBE, 'latest']));
  if (probeBalance < parseEther('0.05')) throw new Error(`Probe wallet has only ${formatEther(probeBalance)} QMS; fund it first`);
  step('production-build-ready', { hostPermissions: manifest.host_permissions, probeBalance: formatEther(probeBalance) });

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

    // Create wallet
    await popup.click(sel('create-wallet-btn'));
    await popup.fill(sel('password-input'), PASSWORD);
    await popup.fill(sel('password-confirm-input'), PASSWORD);
    await popup.click(sel('submit-onboarding-btn'));
    await waitVisible(popup, 'backup-reveal');
    const words = [];
    for (let i = 0; i < 12; i++) {
      await waitVisible(popup, 'backup-word');
      if (await popup.locator(sel('backup-reveal-btn')).count()) {
        await popup.click(sel('backup-reveal-btn'));
        await popup.waitForFunction(() => !document.querySelector('[data-testid="backup-word"]')?.textContent?.includes('•'));
      }
      words.push((await popup.locator(sel('backup-word')).innerText()).trim());
      if (i < 11) await popup.click(sel('backup-next-btn')); else await popup.click(sel('backup-to-confirm-btn'));
    }
    await waitVisible(popup, 'backup-confirm');
    for (let j = 0; j < 3; j++) {
      const label = await popup.locator(`label.field:has([data-testid="challenge-input-${j}"]) span`).innerText();
      const n = Number(label.match(/#(\d+)/)?.[1]);
      await popup.fill(sel(`challenge-input-${j}`), words[n - 1]);
    }
    await popup.click(sel('backup-confirm-btn'));
    await waitVisible(popup, 'main-screen');
    step('wallet-created-backup-confirmed');

    await popup.click(sel('nav-receive'));
    await waitVisible(popup, 'receive-address');
    const address = (await popup.locator(sel('receive-address')).innerText()).trim();
    step('extension-address', { address });

    // Fund fresh wallet from the M0 probe wallet on real QMS Testnet.
    const funding = await fundFromProbe(address, parseEther('0.2'));
    step('funded-from-m0-probe', funding);
    await popup.click(sel('nav-home'));
    await waitVisible(popup, 'home-balance');
    await popup.waitForFunction(() => /0\.2\b/.test(document.querySelector('[data-testid="home-balance"]')?.textContent ?? ''), null, { timeout: 20000 });
    await shot(popup, '11-live-qms-funded.png');
    step('real-balance-visible', { text: (await popup.locator(sel('home-balance')).innerText()).replace(/\s+/g, ' ') });

    // Send 0.05 QMS to a normal test address through the UI.
    await popup.click(sel('nav-send'));
    await waitVisible(popup, 'send-tab');
    await popup.fill(sel('send-to-input'), RECIPIENT);
    await popup.fill(sel('send-amount-input'), '0.05');
    await popup.click(sel('send-review-btn'));
    await waitVisible(popup, 'send-review', 30000);
    const warnings = await popup.locator(sel('warnings') + ' li').allInnerTexts();
    await shot(popup, '12-live-qms-send-review.png');
    if (await popup.locator(sel('send-warning-ack')).count()) await popup.locator(sel('send-warning-ack')).check();
    await popup.click(sel('send-confirm-btn'));
    await waitVisible(popup, 'send-success', 30000);
    const hash = (await popup.locator(sel('sent-hash')).innerText()).trim();
    step('real-send-broadcast', { hash, warnings });
    await shot(popup, '13-live-qms-broadcast.png');

    await popup.click(sel('send-view-activity'));
    await waitVisible(popup, 'activity-tab');
    // Wait for THIS outgoing transaction to reach finalized in the UI (not just the incoming funding record).
    await popup.waitForSelector(`${sel('activity-list')} [data-hash="${hash}"][data-status="finalized"]`, { timeout: 180000 });
    await sleep(500);
    await shot(popup, '14-live-qms-activity-finalized.png');
    // The public dRPC endpoint is load-balanced and can transiently return null for a very recent hash
    // even after another backend already served the receipt. Retry briefly before failing.
    let receipt = null;
    for (let i = 0; i < 15 && !receipt; i++) {
      receipt = await rpc('eth_getTransactionReceipt', [hash]);
      if (!receipt) await sleep(1500);
    }
    if (!receipt) throw new Error(`Receipt still unavailable from RPC after retries: ${hash}`);
    // Different dRPC backends can briefly report different finalized heights; retry until this backend agrees.
    let fin = null;
    let finalized = false;
    for (let i = 0; i < 30 && !finalized; i++) {
      fin = await rpc('eth_getBlockByNumber', ['finalized', false]);
      finalized = BigInt(fin.number) >= BigInt(receipt.blockNumber);
      if (!finalized) await sleep(1500);
    }
    if (!finalized || receipt.status !== '0x1') throw new Error(`Live tx not successful/finalized: status=${receipt.status} finalized=${finalized} block=${BigInt(receipt.blockNumber)} finalizedBlock=${fin ? BigInt(fin.number) : 'n/a'}`);
    step('real-send-finalized', { hash, block: Number(BigInt(receipt.blockNumber)), finalizedBlock: Number(BigInt(fin.number)), gasUsed: Number(BigInt(receipt.gasUsed)), effectiveGasPrice: receipt.effectiveGasPrice });

    // Lock / unlock round trip.
    await popup.click(sel('lock-btn'));
    await waitVisible(popup, 'lock-screen');
    await popup.fill(sel('unlock-password-input'), PASSWORD);
    await popup.click(sel('unlock-btn'));
    await waitVisible(popup, 'main-screen', 30000);
    await popup.click(sel('nav-receive'));
    await waitVisible(popup, 'receive-address');
    const addressAfterUnlock = (await popup.locator(sel('receive-address')).innerText()).trim();
    if (addressAfterUnlock.toLowerCase() !== address.toLowerCase()) throw new Error('Address changed after lock/unlock');
    step('lock-unlock-roundtrip', { address: addressAfterUnlock });

    // Switch to Sepolia and verify read path; no Sepolia funds are available, so no live Sepolia transfer is attempted.
    await popup.click(sel('nav-home'));
    await waitVisible(popup, 'home-tab');
    await popup.selectOption(sel('chain-select'), '11155111');
    await sleep(3500);
    await waitVisible(popup, 'home-tab');
    const sepoliaText = (await popup.locator(sel('home-tab')).innerText()).replace(/\s+/g, ' ').slice(0, 600);
    await shot(popup, '15-live-sepolia-home.png');
    const sepoliaSelected = await popup.locator(sel('chain-select')).inputValue();
    if (sepoliaSelected !== '11155111') throw new Error('Could not switch to Sepolia');
    step('sepolia-switch-read-path', { selected: sepoliaSelected, homeText: sepoliaText });

    results.ok = true;
    results.finishedAt = new Date().toISOString();
    results.address = address;
    results.fundHash = funding.hash;
    results.sendHash = hash;
    results.blockNumber = Number(BigInt(receipt.blockNumber));
    results.finalizedBlock = Number(BigInt(fin.number));
    results.sepolia = { selected: sepoliaSelected, homeText: sepoliaText, liveTransfer: 'not executed: no Sepolia test ETH available' };
    results.consoleErrors = consoleErrors;
    fs.writeFileSync(OUT, JSON.stringify(results, null, 2) + '\n');
    console.log('[live-qms] PASS');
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
  console.error('[live-qms] FAILED:', error);
  process.exitCode = 1;
});
