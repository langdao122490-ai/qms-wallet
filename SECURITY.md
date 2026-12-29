# Security Policy

QMS Wallet is an **unaudited testnet prototype**. It must not be used with real assets. The contracts, Passkey/paymaster policy and local bundler have known production gaps documented in [docs/m3-report.md](docs/m3-report.md) §4 and [README.md](README.md).

## Reporting a vulnerability

Please report security issues **privately** through GitHub's [private vulnerability reporting](https://github.com/langdao122490-ai/qms-wallet/security/advisories/new) (the **Security** tab → **Report a vulnerability**). Do not open a public issue, pull request or discussion for an unpatched vulnerability.

Include, where possible:

- a description of the issue and its impact;
- the affected component (extension background, popup, approval window, contracts, bundler, SDK or build scripts);
- step-by-step reproduction or a proof of concept;
- the commit, release or file version you tested;
- any suggested mitigation.

This is a spare-time project, so please allow a reasonable period for triage and a fix before public disclosure. Good-faith research that respects user privacy and does not put real funds or third-party systems at risk is welcome.

## Scope

In scope: the extension source under `src/`, the contracts under `packages/contracts/`, the bundler under `packages/bundler/`, the SDK under `packages/sdk/`, and the build/package scripts.

Out of scope: the QMS network itself, public RPC providers, third-party dependencies, and issues that only affect testnet faucet funds.

## Secrets

Never commit recovery phrases, private keys, `.secrets/`, `.env*` files or API keys. Build output and bundled code are checked for test secrets by `npm run audit`; the live E2E scripts expect their keys in the ignored `.secrets/` directory.
