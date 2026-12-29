# QMS Wallet

A multi-chain EVM browser wallet (Chrome MV3) built with a QMS-first, post-quantum-ready architecture. The M1 EOA wallet supports **QMS Testnet** and **Ethereum Sepolia**; M3 adds ERC-4337 v0.8 smart accounts, Paymaster sponsorship and EIP-7702 on QMS Testnet; PQ verification remains interface-only until QMS publishes its account-level scheme.

[![CI](https://github.com/langdao122490-ai/qms-wallet/actions/workflows/ci.yml/badge.svg)](https://github.com/langdao122490-ai/qms-wallet/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js 22+](https://img.shields.io/badge/Node.js-22%2B-339933.svg)](https://nodejs.org/)
[![Chrome MV3](https://img.shields.io/badge/Chrome-MV3-4285F4.svg)](https://developer.chrome.com/docs/extensions/develop/concepts/mv3)

<p align="center">
  <img src="docs/screenshots/redesign/23-home-en.png" alt="QMS Wallet home screen" width="300" />
  <img src="docs/screenshots/24-m3-smart-tab.png" alt="QMS Wallet Smart tab" width="300" />
</p>

**QMS Builder Program (Cohort 2):** [project profile and shipping evidence](docs/builder-program.md) · [90-day plan](docs/90-day-plan.md) · [program page](https://qms.finance/builders-program) · [privacy policy](docs/privacy-policy.md)

> **Status: M1 (EOA MVP, QMS + Sepolia live acceptance), M2 engineering (replacement/cancel, custom RPC, privacy mode, packaging), M3 (ERC-4337 v0.8 smart accounts with real browser WebAuthn Passkey, Paymaster-sponsored transfers, EIP-7702 upgrade, self-hosted light bundler), and M4 interface-only (algorithm-agnostic PQ verifier interface, stub, registry, fee hook, migration guide) complete, version 0.1.2.** Testnet prototype — not audited; bundler is a local light service, not production infrastructure. **No PQ algorithm is implemented or enabled**; QMS has not published its account-level scheme. Do not use with real assets.
>
> - QMS Testnet live acceptance passed: a real transfer sent from the extension reached `finalized` (`0xeb17e575…cf556`, block 242111 / finalized 242112).
> - Ethereum Sepolia live acceptance passed: imported test wallet `0xAD7c…B9b5` sent 0.01 Sepolia ETH (`0x77311cec…e8e14a`, block 12430644 / finalized 12430653, 21000 gas) and the UI showed `Finalized` for that hash.
> - M2 mock extension E2E adds: custom RPC save/verify/clear, privacy-mode mask/reveal, and cancel-pending replacement at the same nonce (+10% fees), alongside the full M1 flow.
> - Store package: `artifacts/qms-wallet-0.1.2.zip` (SHA-256 in [docs/m2-package.json](docs/m2-package.json)).
> - GitHub prerelease: [v0.1.2](https://github.com/langdao122490-ai/qms-wallet/releases/tag/v0.1.2) with the installable testnet zip attached (pre-release, not audited).
> - v0.1.2 fixes QWAP/ConnectKit wallet connection: supports EIP-2255 `wallet_requestPermissions` / `wallet_getPermissions` for `eth_accounts`, and keeps connect requests pending while the wallet is locked or uninitialized, opens the wallet popup for unlock/onboarding, then continues to approval.
> - M3 QMS Testnet pass (wallet UI + Chromium virtual WebAuthn authenticator): Passkey smart account `0xbdbf…395d` created via real `navigator.credentials.create`; a 0.01 QMS transfer signed by `navigator.credentials.get` was paid by `QmsPaymaster` (UserOp tx `0x881a…f73d`, finalized). EOA `0x9063…F64c` was upgraded via EIP-7702 and a 0.02 QMS transfer from the original address was sponsored (UserOp tx `0x5b49…d926`, finalized). Details: [docs/m3-report.md](docs/m3-report.md), [docs/m3-live-extension-results.json](docs/m3-live-extension-results.json), [docs/m3-aa-flow-results.json](docs/m3-aa-flow-results.json).
> - M3 contracts on QMS Testnet: EntryPoint `0xc775bb5927f29d06e61384dfb26f7d88e06703a4`, Factory `0x4f242bdec1c98ab12aa2a3580914baa1cb7a243d`, ECDSAVerifier `0x03e090d575f8e4d38395581373c82d912c9aedbd`, PasskeyVerifier `0x4640f3945f430adf6c09e37fb176ecb0cd1e42f6`, Paymaster `0xf65f20c67c64b63a06c72f942d3cde393bb0d2ca`.
> - M4 (interface only): `IPQVerifier`/`PQVerifierStub`/`PQVerifierRegistry` + `estimatePQVerificationOverhead` hook + placeholder tests + [docs/pq-migration.md](docs/pq-migration.md). No PQ algorithm, precompile, scheme id or gas value is assumed; official QMS account-level spec is still pending ([docs/m4-report.md](docs/m4-report.md)).
> - Reports: [docs/m1-report.md](docs/m1-report.md), [docs/m2-report.md](docs/m2-report.md), [docs/m3-report.md](docs/m3-report.md), [docs/m4-report.md](docs/m4-report.md); store draft: [docs/m2-store-listing.md](docs/m2-store-listing.md).

## Features (M1)

- BIP39 create/import (12 or 24 words), mandatory backup confirmation, one-word-at-a-time reveal, encrypted vault.
- Multi-account (BIP44 `m/44'/60'/0'/0/{index}`), account rename/select/add, multi-chain switching.
- Multi-wallet management: keep up to 10 independent recovery-phrase wallets in one extension profile, import an existing phrase or create another wallet, then switch wallets without opening a second browser profile. Each wallet keeps its own accounts, balances, activity, and smart-account ownership.
- Data-driven chain configuration derived from ethereum-lists/chains JSON: QMS Testnet (19480) and Sepolia (11155111) built in.
- Native receive / EIP-1559 send / balance / activity / transaction details.
- QMS-aware transaction pipeline:
  - default `maxFeePerGas = 2 × next-block baseFee + maxPriorityFeePerGas` (never uses `eth_gasPrice` as max fee);
  - gas limit = `ceil(estimate × 1.20)` for every transfer/call, user can raise it;
  - failed simulation blocks sending; balance check reserves pending transactions;
  - new-address, large-transfer, contract-call and unknown-calldata warnings;
  - statuses `pending → included → finalized` using the explicit `finalized` tag; no countdown; reverted transactions are never shown as successful.
- History merges Blockscout v2 transactions + withdrawals (no-transaction rewards) + local pending records; balance always comes from RPC.
- Speed up / cancel pending transactions at the same nonce; replacement fees must be at least 10% higher than the pending transaction; cancel sends 0 to yourself; the old record is marked replaced/cancelled.
- Privacy mode masks balances and activity amounts; a reveal button shows them for 15 seconds.
- Per-chain custom RPC override: URL validation (HTTPS only, HTTP only for localhost), optional host permission requested for that origin only, live `eth_chainId` verification before saving, dRPC/API keys can live in the URL and are never logged.
- Store packaging (`npm run package`) produces a Chrome Web Store zip plus SHA-256.
- EIP-1193 provider + EIP-6963 discovery, read-only method whitelist, EIP-2255 `eth_accounts` permissions (`wallet_requestPermissions` / `wallet_getPermissions`), and approval windows for connect, `personal_sign`, `eth_signTypedData_v4`, `eth_sendTransaction`, `wallet_switchEthereumChain`; reject returns 4001. Connect requests stay pending while the wallet is locked or not yet initialized, open the wallet popup for unlock/onboarding, then continue to approval.
- Phishing checks: punycode display, mixed-script/confusable characters, protected-brand lookalikes and deceptive subdomains; block-level warnings require explicit acknowledgement.
- English-first UI (new profiles default to English) with a simplified Chinese language toggle, auto-lock, password attempt backoff, security settings, password-gated one-word-at-a-time backup reveal.

## Quick start

Requirements: Node.js 22+ and Chrome/Chromium 111+.

```powershell
cd qms-wallet
npm ci
npm run typecheck
npm test
npm run build
npm run audit
```

Load `qms-wallet/dist` via `chrome://extensions` → Developer mode → **Load unpacked**.

The popup is 380px wide. Use a fresh Chrome profile for testing.

### Interface

The popup is organized around four primary destinations: **Home**, **Activity**, **Smart**, and **Settings**. Sending and receiving are task pages launched from the Home actions, with a back button on every task page.

- **Home** puts the balance, network, address, Send/Receive actions, and recent activity in one glanceable view.
- **Backup** offers two viewing modes: Safe mode reveals one word at a time, while Full mode shows the complete ordered phrase for faster transcription. Both require the same challenge-word verification; switching modes or continuing clears revealed words from the view.
- **Wallets** are managed from the wallet name above the account selector. Use **Add wallet** to import another recovery phrase or create a new independent wallet, then switch between wallets from the same sheet. All wallets share the profile unlock password and can be switched instantly while unlocked.
- **Send** is a three-step flow: enter details, review the recipient and maximum cost separately, then confirm. Warnings and acknowledgement stay on the review step.
- **Receive** presents the full address, copy action, and network context without a placeholder QR image.
- **Activity** adds All / In progress / Completed filters. Pending-transaction replacement opens as a focused bottom sheet instead of an inline panel at the top of the page.
- **Smart** leads with account state and primary actions; bundler configuration is secondary and collapsed by default.
- **Settings** groups general preferences, network/data providers, and security/recovery instead of presenting one undifferentiated form.
- The dApp approval window shares the same visual system and keeps origin, action, amount, fees, warnings, and approval controls clearly separated.
- **Language:** fresh profiles start in English; the header button and Settings offer English / 简体中文. A saved choice is kept across restarts, and switching updates date formatting and the document language.

Chinese and English layouts at 380×600 and 360×600 are checked in [docs/screenshots/redesign](docs/screenshots/redesign). The toolbar-opened popup is also verified as a real 380×600 extension window in [25-real-toolbar-popup-zh.png](docs/screenshots/redesign/25-real-toolbar-popup-zh.png). The older end-to-end screenshots in [docs/screenshots](docs/screenshots) are regenerated by `npm run e2e`.

## Tests

| Command | What it does |
|---|---|
| `npm run typecheck` | TypeScript strict, no emit |
| `npm test` | Vitest unit tests (89 tests): default settings, vault, multi-wallet collection/migration, derivation/signing, EIP-1559 serialization, replacement fee bump, custom RPC URL validation, WebAuthn DER/base64url helpers, M4 PQ fee-hook/interface placeholder checks, fee/gas/finality SDK, phishing, history merge, formatting, EIP-2255 permissions, protocol/i18n |
| `npm run e2e` | Loads the real built extension in Chromium against a local mock EVM: create → backup → receive → send → finalized, plus EIP-6963 connect, `personal_sign`, dApp send, reject 4001, whitelist check, EIP-2255 permissions, deferred connect after relock, custom RPC, privacy mode, replacement, and two-wallet B → A transfer with relock/unlock |
| `npm run e2e:live` | Builds production `dist`, loads it, and performs a real QMS Testnet transfer from a fresh wallet funded by the M0 probe wallet; waits for finalized. Testnet only; consumes a small amount of test QMS |
| `npm run e2e:live:sepolia` | Builds production `dist`, imports the funded Sepolia test mnemonic from `.secrets/sepolia-test-wallet.json`, sends 0.01 Sepolia ETH, and waits for `finalized` (about 13 minutes). Sepolia testnet only |
| `node test/e2e/run-live-m3.mjs` | M3 live E2E on QMS Testnet: builds the extension with a temporary local bundler URL, uses a Chromium virtual WebAuthn authenticator, creates a Passkey smart account, sends a Paymaster-sponsored transfer, upgrades the imported EOA via EIP-7702 and sends a second sponsored transfer. Consumes test QMS per run |
| `npm run audit` | Static release audit of `dist/` (permissions, optional host permissions, CSP, no inline/remote code, no test secrets in output) |
| `npm run audit:prod` | `npm audit --registry=https://registry.npmjs.org --omit=dev` |
| `npm run package` | Build + audit + create `artifacts/qms-wallet-<version>.zip` and `docs/m2-package.json` |

Latest recorded results:

- Unit: **15 files / 89 tests passed** (`test/unit/`).
- Mock extension E2E: **PASS** — [docs/m1-e2e-results.json](docs/m1-e2e-results.json), screenshots 01–10, 21–23, and 29–32. Covers M1 flows plus M2 custom RPC, privacy mode, cancel-pending replacement, and multi-wallet import, relock/unlock, and B → A transfer.
- QMS Testnet live E2E: **PASS** — [docs/m1-live-qms-results.json](docs/m1-live-qms-results.json), screenshots 11–15.
- Ethereum Sepolia live E2E: **PASS** — [docs/m1-live-sepolia-results.json](docs/m1-live-sepolia-results.json), screenshots 16–20.
- M3 live extension E2E (QMS Testnet, Chromium virtual WebAuthn): **PASS** — [docs/m3-live-extension-results.json](docs/m3-live-extension-results.json), screenshots 24–28.
- M3 protocol-level Node flow: **PASS** — [docs/m3-aa-flow-results.json](docs/m3-aa-flow-results.json).
- Static audit: **PASS** — [docs/m1-audit-results.json](docs/m1-audit-results.json) (11 checks).
- Store package (v0.1.2): `artifacts/qms-wallet-0.1.2.zip`, 14 files, 345,309 bytes, SHA-256 `dad522275af7e69ead27a0b35c4bbbe497a58b1b02bd3a4a953aa46e1cb6b105` — [docs/m2-package.json](docs/m2-package.json).
- `npm audit` (all dependencies, official registry): 0 vulnerabilities; `overrides.tmp=0.2.7` resolves a build-tool-only advisory in `solc`'s dependency chain.
- Live E2E requires testnet funds: QMS via the M0 probe wallet; Sepolia via the imported `.secrets/sepolia-test-wallet.json` (0.04 Sepolia ETH remains in that test wallet after the 0.01 ETH acceptance transfer).

## Security model (summary)

- **Keys stay in the background service worker.** The popup and content scripts never receive a private key. During onboarding backup, Safe mode requests and displays one word at a time through the capability session; Full mode requests each word separately through that same session and temporarily keeps the collected phrase in popup memory only for the active reveal view. Switching modes, continuing to verification, completing backup or closing the popup clears that view state, and the challenge words are still required. Settings reveal requires the password again and expires after 60 seconds. The popup also handles a full mnemonic when the user types it to import a wallet; it is sent once to the background for encryption and the form is cleared.
- **Independent wallets in one profile.** Every wallet has its own random salt, IV, and AES-256-GCM ciphertext under the shared profile password; adding a wallet re-verifies that password. While unlocked, the service worker holds the mnemonic map only in background memory so wallet switching is immediate. Locking, service-worker suspension, or failed wallet-switch verification clears that map. Importing a duplicate phrase is rejected. Wallet management and switching are blocked while a dApp approval is open, connected sites receive `accountsChanged`, and smart-account records are scoped to their owning wallet. The legacy single-vault key is migrated once to the collection and removed only after the new copy is stored.
- **Vault:** PBKDF2-SHA256 with 600,000 iterations, random 32-byte salt, AES-256-GCM with random 96-bit IV, AAD bound to the vault id. Account addresses are re-derived from the seed at every unlock and checked against stored metadata.
- **Locking:** auto-lock alarm (default 15 minutes), explicit lock, lock clears keyring state and pending approvals. Service worker suspension also loses in-memory keys. Failed password attempts back off exponentially from the 5th try.
- **dApp isolation:** page → MAIN-world provider → isolated content relay → background port. The origin comes from `port.sender`, never from page messages. Only whitelisted methods are routed; internal wallet messages are rejected from any non-extension-page sender. Every sensitive request opens a separate approval window showing origin, chain, method, summary, raw params, fees and warnings.
- **Permissions:** `storage`, `alarms`, `clipboardWrite` only. Host permissions are generated from configured RPC/history origins (4 HTTPS origins for production). Custom RPC uses `optional_host_permissions` and asks Chrome only for the configured origin; HTTP custom RPC is loopback-only and every custom endpoint is checked with `eth_chainId` before saving. No `tabs`, `webRequest`, `debugger`, `cookies`, `<all_urls>` host permission, remote code, inline scripts or `eval`.
- **dRPC/API keys:** optional Etherscan V2 keys and custom RPC URLs (which may carry a dRPC key) are stored locally, never logged, and never embedded in the build or telemetry.
- **Replacement safety:** only pending locally-originated transactions from the selected account can be replaced; replacement fees must each be at least 10% higher, gas is re-estimated with +20%, balance is re-checked without double-counting the original, and the user sees a review panel before signing.
- **Site access disclosure:** the provider must be present on dApp pages, so `content_scripts` matches `http://*/*` and `https://*/*`. Chrome will show “Read and change all your data on all websites”. The content script only relays provider messages; it cannot access keys, vault internals or internal wallet methods.
- **No telemetry.** RPC/history requests go only to the configured endpoints; the optional Etherscan V2 key is stored locally and used only for that API.

See [docs/privacy-policy.md](docs/privacy-policy.md) and [docs/m1-report.md](docs/m1-report.md) §2 for the detailed model.

## Project layout

```text
src/
  manifest.json              # source manifest; host_permissions generated at build time
  background/                # vault, keyring, tx pipeline, history, provider router/approvals
  content/                   # content.ts relay + inject.ts EIP-1193/EIP-6963 provider (MAIN world)
  popup/                     # React popup UI
  approval/                  # React approval window UI
  shared/                    # chain config, protocol, i18n, phishing, formatting, UI client
  assets/icons/              # generated locally by scripts/make-icons.mjs
packages/
  sdk/                       # @qms-wallet/sdk — pure fee/gas/finality math, no keys
  contracts/src/M0Probe.sol  # M0 probe contract (deployed/verified on QMS Testnet)
  contracts/src/m3/          # ERC-4337 v0.8 SmartAccount, factory, ECDSA/Passkey verifiers, Paymaster
  contracts/src/m4/          # algorithm-agnostic IPQVerifier, reverting stub, empty registry (interface only)
  contracts/artifacts/m3/    # solc-js compiled ABI + bytecode
  contracts/artifacts/m4/    # interface/placeholder artifacts
  bundler/                   # self-hosted lightweight ERC-4337 bundler (development/acceptance, not production)
scripts/                     # build, audit, icons, M0 probes, testnet funding helper
test/unit/                   # vitest
test/e2e/                    # mock server, extension E2E, live QMS E2E
docs/                        # findings, M1 plan, M1 report, audit/E2E results, screenshots
```

## QMS specifics (measured, not assumed)

All QMS-specific policy is isolated in the chain config + `@qms-wallet/sdk` fee/gas/finality helpers and tested:

- QMS Testnet: chain ID 19480 (`0x4c18`), native QMS (18 decimals), RPC `https://rpc.testnet.qms.finance`, explorer `https://testnet.qmsscan.io`, faucet `https://faucet.testnet.qms.finance`.
- PoUW block production is probabilistic (48-block sample mean 9.55s, median 7s, range 1–29s) → no countdown.
- Finality is explicit; wallet waits for the `finalized` tag. `safe` is not used as proof of completion.
- `eth_gasPrice` on QMS equals priority + 2× latest base fee; the wallet computes its own `maxFee` from the predicted next base fee.
- Gas estimate is a near-minimum for current state → +20% buffer everywhere, manual raise allowed.
- `debug_*`/`trace_*` are unavailable on the public RPC; simulation failure handling uses `eth_estimateGas`/RPC errors only.
- Each block pays previous-block rewards as EIP-4895 withdrawals without a transaction → history merges withdrawals; balance is never derived from the transaction list.
- Type 4 (EIP-7702) was verified live in M0 (see [docs/qms-findings.md](docs/qms-findings.md) §8.3). Type 3 is rejected and never constructed.
- No account-level PQ algorithm, precompile or EntryPoint address is assumed; M4 waits for QMS's published scheme.

Full M0 evidence: [docs/qms-findings.md](docs/qms-findings.md), [docs/m0-probe-results.json](docs/m0-probe-results.json), [docs/m0-funded-results.json](docs/m0-funded-results.json).

## Builder Program (Cohort 2)

QMS Wallet is applying to the [QMS Builder Program](https://qms.finance/builders-program) as a **wallet and post-quantum smart-account user surface**. The public [project profile](docs/builder-program.md) collects the verifiable shipping evidence in one place (live QMS Testnet transactions and deployed M3 contracts, re-checked against the RPC on 2026-12-29), and the [90-day plan](docs/90-day-plan.md) describes the path from verified testnet prototype to a public QMS Testnet beta. The wallet itself is not a token or a fundraising product: it is open source under MIT, keeps keys on-device, and has no telemetry.

## Known limitations

- Sepolia full history requires an optional Etherscan V2 key (public Blockscout blocks server requests; without a key only local records are shown; balances still come from RPC). The live Sepolia transfer itself passed without a key.
- Wallet-native sends support native assets only. dApps can send contract calls (common ERC-20 selectors are decoded); ERC-20 portfolio/send is not in M1.
- Replacement/cancel, custom RPC, dRPC-key URLs and privacy mode are implemented and covered by mock E2E; a live QMS/Sepolia replacement is not yet run on-chain.
- Custom RPC optional-permission flow is tested in E2E with the mock RPC origin pre-granted; the real browser permission prompt path should still be manually confirmed before store submission.
- EIP-712 signing is unit-tested but not exercised in the Playwright page flow yet.
- Receive page uses a local emblem placeholder, not a real QR encoder.
- All wallets in a profile share one unlock password; up to 10 wallets are supported, and wallet rename/delete are not implemented yet.
- Deadlines/lock timing use Chrome alarms (minute-level settings).
- Smart accounts, Passkey signing, Paymaster sponsorship and EIP-7702 upgrade are **QMS Testnet only**; Sepolia has no M3 contracts. The [M3 report](docs/m3-report.md) §4 lists the unaudited-contract, Passkey-policy and production-bundler gaps. The bundled bundler is a local light service, not a persistent public endpoint.
- **No PQ verification is implemented or enabled.** M4 provides interfaces, a reverting stub, an empty registry, a fee hook and placeholder tests only. No account-level PQ algorithm, precompile, scheme ID or gas constant is assumed.
- No hardware-wallet support, WalletConnect, multi-device Passkey sync or social recovery yet.

## M0 history

M0 (2026-12-28) completed after the user manually funded the probe address from the official faucet:

- `M0Probe` deployed at `0xab6160c12531322503f4474a2e9cf624e0fde4db` and source-verified on QMSScan.
- Real EIP-7702 type-4 transaction `0x012ea9a3…9354fc` included and finalized; delegation executed `setValue(42)` and a later regular call set 77 through the delegated EOA.
- M0 scripts: `npm run probe:m0` (read-only/types) and `npm run probe:m0:funded` (explicit broadcast opt-in; uses `.secrets/m0-probe-wallet.json`).

## Next milestones

- **M5 / next 90 days — production hardening and public testnet beta:** external security review, persistent HTTPS bundler, manual permission-flow QA, a dApp/Passkey Playwright matrix, store listing and user pilots. See the [90-day plan](docs/90-day-plan.md).
- **PQ accounts:** the M4 interface stage is complete (see [docs/m4-report.md](docs/m4-report.md) and [docs/pq-migration.md](docs/pq-migration.md)). A concrete PQ verifier, deployment and wallet PQ paths remain blocked on QMS publishing its account-level scheme; no algorithm parameters, precompile addresses, scheme IDs or gas constants are invented here.
- **M2/M3 store-submission items:** remain and require the publisher account and final-size marketing assets (see [docs/m2-store-listing.md](docs/m2-store-listing.md)).
