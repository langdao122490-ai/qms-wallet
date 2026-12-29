# QMS Wallet — 90-day plan (QMS Builder Program, Cohort 2)

**Start:** upon acceptance into Cohort 2 (this plan is submitted with the application, 2026-12-29).  
**Goal:** move QMS Wallet from a verified single-developer testnet prototype to a **public QMS Testnet beta with external users, a production-grade bundler, reviewed contracts and a concrete PQ-account integration path**.

Targets in this document are commitments for the program, not current traction.

## Starting point

- Working Chrome MV3 wallet: BIP39/BIP32/BIP44 vault, multi-account and multi-wallet, EIP-1559 send/receive, history, replacement/cancel, privacy mode, custom RPC, phishing checks, English-first UI with a simplified Chinese toggle.
- M3 smart accounts on QMS Testnet: real browser WebAuthn Passkey creation and signing, Paymaster-sponsored transfers, EIP-7702 upgrade, self-hosted light bundler.
- QMS-specific policy is measured and unit-tested; live QMS and Sepolia acceptance transactions and M3 contracts are on-chain (see [builder-program.md](builder-program.md)).
- M4 interface-only PQ verifier, stub, registry and fee hook are ready for an official QMS scheme.
- Not yet: external users, persistent public bundler, independent audit, Chrome Web Store listing, production monitoring.

## Days 1–30 — Harden and make it easy to try

**Objectives:** reproducible CI, persistent bundler, demo and onboarding, audit scope freeze.

1. **Infrastructure**
   - Deploy the bundler as a persistent HTTPS service with a queue, per-IP/per-account rate limits, `maxCostPerOp` caps, structured logs, health checks and alerts; keep the signing key in a managed secret store.
   - Provide a reproducible container deployment and a documented fallback to a user-supplied bundler URL. Do not ship production keys in the extension.
2. **Quality and security**
   - Keep the GitHub Actions CI green on every pull request (typecheck, 84+ unit tests, build, 11-point static audit, dependency audit).
   - Add a Chromium extension E2E job covering custom-RPC permission prompts, EIP-712 and Passkey flows; manually verify the real browser permission prompt path before any store submission.
   - Freeze the audit scope for the smart-account contracts, paymaster policy, bundler and background key handling; request quotes and book an independent review.
   - Publish a short threat model and a signed 0.1.x testnet release with checksums.
3. **Distribution**
   - Publish a 3–5 minute demo video and a “Try QMS Wallet on testnet” guide (install, faucet, first transfer, connect a dApp).
   - Submit a Chrome Web Store beta listing if the publisher account is ready; otherwise publish a signed zip and manual-install guide.
   - Recruit the first 10 external testers from the QMS community for structured feedback.

**Exit criteria (Day 30):** persistent bundler returns a valid `eth_supportedEntryPoints` response and processes a test UserOperation; CI is green; audit scope and vendor are booked; at least 10 external testers complete onboarding and at least 5 report back.

## Days 31–60 — Pilot users and PQ readiness

**Objectives:** real testnet usage, dApp integration feedback, PQ integration decision.

1. **User pilot**
   - Onboard at least **25 external funded QMS Testnet wallets** through the QMS community, with a weekly feedback loop and a public issue board.
   - Run at least **3 dApp integration tests** (EIP-6963 discovery, connect, `personal_sign`, typed data, transaction approval) and publish an integration guide for QMS dApps.
   - Fix the highest-friction onboarding and approval-flow issues reported by testers; add testnet QR receiving and wallet rename/delete if testers rank them highest.
2. **PQ account readiness**
   - Track QMS's official account-level PQ specification. When it is published, implement the verifier against the official interface and test vectors, measure verification gas, and run an end-to-end Passkey + PQ UserOperation on testnet.
   - If the scheme is not published by Day 60, publish a conformance harness and an explicit list of open questions; continue to assume no algorithm, precompile, scheme ID or gas constant.
3. **Measurement**
   - Publish a monthly, privacy-preserving metrics page: opt-in pilot cohort count, on-chain Passkey smart accounts created through the public factory, funded testnet wallets, UserOperation counts and testnet transaction counts for the opt-in cohort. No wallet telemetry is added.

**Exit criteria (Day 60):** at least 25 funded external testnet wallets and 15 weekly active pilot wallets (defined as a wallet that signs or sends at least one transaction in the past 7 days); at least 3 dApp integrations tested; PQ integration status documented.

## Days 61–90 — External review, mainnet readiness and report

**Objectives:** reviewed code, production operations and a public program report.

1. **Independent review**
   - Complete an external security review of the contracts, bundler and extension key handling; publish the scope, findings and fixes.
   - Address all critical/high findings before recommending any use with real funds.
2. **Production readiness**
   - Harden the bundler with monitoring, alerts, an incident runbook and key-rotation procedure; publish uptime and error-rate numbers for the pilot.
   - Publish a mainnet/Testnet-2 readiness checklist: audit status, QMS chain parameters, PQ scheme status, supported OS/browser versions and known limitations.
3. **Scale the pilot and report**
   - Target **100 cumulative funded testnet wallets**, **40 weekly active pilot wallets**, **500 UserOperations** and **10 dApp integrations tested** by Day 90.
   - Publish a public end-of-program report with metrics, user feedback, what shipped, what did not, and the next 90-day roadmap. Share demos and updates with the QMS community.

## Measurement definitions

- **Funded wallet:** a distinct externally owned or smart-account address that has received testnet QMS and is linked to an opt-in pilot participant.
- **Weekly active:** a pilot wallet that signs or sends at least one transaction in a rolling 7-day window.
- **UserOperations:** smart-account UserOperations included in finalized QMS Testnet blocks.
- Sources: public QMS Testnet RPC/explorer, opt-in cohort registration and GitHub release statistics. No in-wallet analytics or telemetry.

## Risks and mitigations

| Risk | Mitigation |
|---|---|
| QMS account-level PQ scheme slips | M4 interfaces are ready; ship only against the official spec, never invent parameters. Publish a conformance harness in the meantime. |
| Audit cost or scheduling | Freeze scope by Day 30 and book early; prioritize contracts, bundler and key handling; keep the project open source and the scope small. |
| Bundler abuse or downtime | Rate limits, per-operation caps, allowlist during beta, monitoring, documented fallback URL and a restore runbook. |
| Low user adoption | QMS co-marketing, dApp team introductions, a short onboarding guide, weekly feedback and small, visible improvements. |
| Security incident | Pause the bundler, rotate keys, notify affected pilot users, publish a post-mortem and use the private reporting process in SECURITY.md. |
| No token or token incentive | The wallet stays non-custodial and token-free; growth comes from usability, QMS ecosystem integration and dApp partnerships. |

## Support that would help most from QMS

- Direct engineering access on ERC-4337 v0.8, EIP-7702 and the account-level PQ scheme, including early access to the official specification when available.
- Feedback on the smart-account/paymaster design and the PQ verifier interface.
- Introductions to QMS dApp teams for EIP-6963 integration tests and pilot users.
- Visibility in the “Built on QMS” showcase and community channels for demos and updates.
- Guidance or introductions for the independent security review, and testnet funds for pilot onboarding.

## Learning and sharing

- Publish monthly updates in the repository (`docs/metrics/` and release notes) and share them with the QMS community.
- Open-source reusable pieces: the QMS fee/gas/finality SDK, the PQ verifier interface and test harness, and the WebAuthn Passkey wrapper.
- Document measured QMS findings so other QMS wallets and dApps do not repeat the same integration mistakes.
