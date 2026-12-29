# QMS Builder Program — Cohort 2 project profile

**Project:** QMS Wallet  
**One line:** A QMS-first, post-quantum-ready EVM browser wallet with EOA, ERC-4337 Passkey accounts, Paymaster sponsorship and EIP-7702.  
**Category:** Wallets (ERC-4337 smart accounts / post-quantum account readiness)  
**Stage:** Testnet — working Chrome MV3 extension, live QMS Testnet and Sepolia acceptance, M3 smart-account flows on QMS Testnet  
**Repository:** <https://github.com/langdao122490-ai/qms-wallet>  
**License:** MIT  
**Evidence checked:** 2026-12-29 against QMS Testnet RPC (`eth_chainId = 19480`, finalized block 248,548) and Sepolia RPC

> This is a testnet prototype and is **not audited**. No post-quantum (PQ) algorithm is implemented or enabled. QMS has not published an account-level PQ scheme, so the project exposes only an algorithm-agnostic interface and does not invent parameters.

## Why QMS

QMS is building a chain for the post-quantum era with a different execution environment from a generic EVM chain: probabilistic proof-of-useful-work block production, explicit `finalized` finality, missing `debug_*`/`trace_*` RPC methods on the public endpoint, and EIP-4895 withdrawal rewards with no transaction. A generic wallet gets these details wrong.

QMS Wallet turns those measured differences into a usable wallet:

- it derives `maxFeePerGas` from the next base-fee prediction instead of `eth_gasPrice`;
- it applies the measured +20% gas-estimate buffer everywhere and waits for the explicit `finalized` tag, with no countdown;
- it merges withdrawal rewards into history while always reading balance from RPC;
- it rejects type-3 transactions and has live-verified EIP-7702 (type 4) support on QMS Testnet;
- all QMS-specific policy is isolated in the chain config and the dependency-free `@qms-wallet/sdk` helpers and is unit-tested.

The wallet is also a distribution surface for QMS's planned account model. Its Smart tab already creates ERC-4337 v0.8 Passkey smart accounts, sends Paymaster-sponsored transfers and upgrades an EOA via EIP-7702 on QMS Testnet. The M4 `IPQVerifier` interface, reverting stub, empty registry and fee hook are the plug-in point for the official account-level PQ verifier once QMS publishes it: no algorithm, precompile, scheme ID or gas constant is assumed in advance.

dApps reach the wallet through EIP-1193 and EIP-6963, with a read-only method whitelist and a separate approval window that shows origin, chain, fees and warnings. The account model, smart-account flow and dApp flow are therefore already in place for QMS ecosystem applications.

## Shipping evidence

The repository contains the code, build scripts, deployments and screenshots. The two user-facing E2E flows below were executed with the real built extension, and the transactions were re-read from the public RPCs on 2026-12-29.

| Evidence | Result | Where |
|---|---|---|
| QMS Testnet EOA transfer (`eth_sendRawTransaction` from the extension) | **Success**, block 242111, status 1; receipt showed explicit finality (finalized block 242112 at run time) | tx [`0xeb17e575…cf556`](https://testnet.qmsscan.io/tx/0xeb17e5757bf8b72bbca470bb017a1bbea35ca900ead2e028df8076a61edcf556); [docs/m1-live-qms-results.json](m1-live-qms-results.json) |
| Ethereum Sepolia EOA transfer (imported test wallet) | **Success**, block 12,430,644, status 1, 21,000 gas; UI showed `Finalized` | tx [`0x77311cec…e8e14a`](https://sepolia.etherscan.io/tx/0x77311cec20f8d06f1c64c40c902459257e3de5de484cce903dca204311e8e14a); [docs/m1-live-sepolia-results.json](m1-live-sepolia-results.json) |
| Passkey smart account created with real `navigator.credentials.create` in Chromium (virtual WebAuthn authenticator), then a 0.01 QMS transfer signed with `navigator.credentials.get` and sponsored by `QmsPaymaster` | **Success**, status 1, block 242813; recipient received 0.01 QMS, smart-account balance returned to 0 | userOp tx [`0x881a…f73d`](https://testnet.qmsscan.io/tx/0x881aeec269a686dd0ac348591f3665196c075a1f5e26256c1af638e0fb8bf73d); [docs/m3-live-extension-results.json](m3-live-extension-results.json) |
| EOA upgraded through EIP-7702, then a sponsored 0.02 QMS transfer from the same address (delegated to `SmartAccount` implementation) | **Success**, status 1, block 242821; recipient received 0.02 QMS | userOp tx [`0x5b49…d926`](https://testnet.qmsscan.io/tx/0x5b4956a20402bdb4b81e88204f929a7d2eaa0972bb72200c3d5424c012e8d926); [docs/m3-live-extension-results.json](m3-live-extension-results.json) |
| Protocol-level M3 flows (Passkey account + EIP-7702, Node client) | **Success**, status 1 | tx `0x8bd85aa2…7007aa` and `0x0ff38220…15e6a1`; [docs/m3-aa-flow-results.json](m3-aa-flow-results.json) |
| Self-hosted lightweight bundler | Packed UserOps, simulated, then sent `handleOps`; not a production service | [docs/m3-report.md](m3-report.md) §2.1 |

### Deployed contracts (QMS Testnet, chain ID 19480)

All addresses below returned non-empty bytecode from `eth_getCode` on 2026-12-29:

| Contract | Address | Code size |
|---|---|---:|
| ERC-4337 v0.8 EntryPoint (self-deployed, non-canonical address) | `0xc775bb5927f29d06e61384dfb26f7d88e06703a4` | 21,738 bytes |
| SmartAccount implementation (EIP-7702 delegation target) | `0x0ee8b8abfa9d155f62155ba5f959d92ca7d18009` | 2,847 bytes |
| SmartAccountFactory | `0x4f242bdec1c98ab12aa2a3580914baa1cb7a243d` | 3,991 bytes |
| ECDSAVerifier | `0x03e090d575f8e4d38395581373c82d912c9aedbd` | 760 bytes |
| PasskeyVerifier | `0x4640f3945f430adf6c09e37fb176ecb0cd1e42f6` | 3,213 bytes |
| QmsPaymaster | `0xf65f20c67c64b63a06c72f942d3cde393bb0d2ca` | 2,234 bytes |
| M0Probe | `0xab6160c12531322503f4474a2e9cf624e0fde4db` | 363 bytes |

### Verification run in the repository

- `npm run typecheck` — pass.
- `npm test` — **14 files, 84 tests passed**, including default settings, vault encryption, key derivation/signing, EIP-1559 serialization, replacement fee bump, custom RPC validation, WebAuthn helpers, PQ interface placeholders, fee/gas/finality SDK, phishing, history merge, formatting and protocol/i18n.
- `npm run build` — production extension built; static audit **11/11 checks passed** (minimal permissions, HTTPS-only hosts, self-only CSP, no remote code/eval, no test secrets in output, no high-risk permissions).
- `npm run audit:prod` — **0 vulnerabilities** in production dependencies.
- Real-key leak scan — the three test-wallet secrets in the ignored `.secrets/` directory do not appear in any scanned repository file.

## Screenshots

| Home | Passkey smart account | EIP-7702 upgraded |
|---|---|---|
| ![Home](screenshots/redesign/23-home-en.png) | ![M3 Passkey account created](screenshots/25-m3-passkey-account-created.png) | ![M3 7702 upgraded](screenshots/27-m3-7702-upgraded.png) |

More in [docs/screenshots](screenshots) and [docs/screenshots/redesign](screenshots/redesign).

## Current transparency notes

- **Stage:** testnet prototype. M1, M2 and M3 are implemented; M4 is interface-only. The contracts are unaudited and the bundler is a local light service, not a persistent public endpoint.
- **Users:** this profile makes no external-user claim. The evidence above is reproducible engineering validation, not market traction. The [90-day plan](90-day-plan.md) describes how the project intends to move from testnet validation to a measured external beta.
- **PQ:** no PQ algorithm is implemented or enabled. The M4 interface exists so that the official QMS account-level scheme can be integrated without redesigning the wallet.
- **Revenue:** there is no token. See the application for the planned sustainability model.

## Links

- [Repository](https://github.com/langdao122490-ai/qms-wallet)
- [README](../README.md)
- [90-day plan](90-day-plan.md)
- [Privacy policy](privacy-policy.md)
- [M3 report](m3-report.md) · [M4 report](m4-report.md) · [PQ migration guide](pq-migration.md)
- [QMS Builder Program](https://qms.finance/builders-program)
