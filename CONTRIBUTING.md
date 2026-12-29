# Contributing

Thanks for helping improve QMS Wallet. The project is an unaudited testnet prototype, so small, well-tested changes are preferred over large rewrites.

## Development

Requirements: Node.js 22+ and Chrome/Chromium 111+.

```bash
npm ci
npm run typecheck
npm test
npm run build
npm run audit
```

Load `dist/` in `chrome://extensions` → Developer mode → **Load unpacked**. The mock extension E2E (`npm run e2e`) needs a Chromium installation; live E2E scripts additionally need funded testnet keys under `.secrets/` and must never be run against mainnet.

## Pull requests

- Run `npm run typecheck`, `npm test`, `npm run build` and `npm run audit` before opening a PR.
- Add or update unit tests for chain-specific policy, key handling, transaction construction and protocol changes.
- Keep QMS-specific policy in the chain config or `@qms-wallet/sdk` helpers rather than spreading it through UI code.
- Do not add remote code, `eval`, telemetry, or broad host permissions. Permission changes need a clear justification and updated docs.
- Do not weaken the vault, key-isolation, approval-window or dApp-origin checks.
- Update the relevant document under `docs/` when behavior or a measured QMS assumption changes.

## Security and secrets

- Never commit recovery phrases, private keys, `.secrets/`, `.env*` files or API keys. Use `.secrets/` for local live-test keys; it is gitignored.
- Smart-contract work is QMS Testnet only until a separate audit and deployment review is complete.
- Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md).

## License

By contributing you agree that your contributions are licensed under the [MIT License](LICENSE).
