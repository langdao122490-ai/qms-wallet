# QMS Wallet — Privacy Policy (draft for Chrome Web Store, M1)

Last updated: 2026-12-28  
Applies to: QMS Wallet browser extension version 0.1.x (testnet software).

## Summary

QMS Wallet is a self-custodial wallet. **We do not operate a backend, do not require an account, and do not collect, sell, rent or share personal data.** The extension has no analytics, telemetry, advertising or crash-reporting SDK.

## Data stored on your device

The following data is stored locally in your browser profile using `chrome.storage.local`:

- Your encrypted vault (recovery phrase encrypted with PBKDF2-SHA256 and AES-256-GCM using your password) and public account metadata (addresses, account names, selected account);
- Application settings (language, auto-lock interval, selected network, optional Etherscan V2 API key);
- Local transaction records, transaction hashes and pending requests needed to show status/history;
- Sites you approved for dApp connection;
- Password-attempt backoff state.

Private keys and the decrypted recovery phrase exist only transiently in the background service worker's memory while the wallet is unlocked and are cleared on lock. We cannot recover your password or recovery phrase.

## Network requests

To provide wallet functionality, the extension sends requests directly from your browser to:

- The JSON-RPC endpoints configured for the selected network (by default `https://rpc.testnet.qms.finance` for QMS Testnet and `https://ethereum-sepolia-rpc.publicnode.com` for Sepolia);
- Block explorer APIs configured for history (by default `https://testnet.qmsscan.io/api/v2` for QMS Testnet; for Sepolia, `https://api.etherscan.io/v2/api` only if you add your own Etherscan V2 API key);
- Custom RPC endpoints you explicitly configure in Settings (M2). A dRPC key or other provider API key may be part of that URL; it is stored locally, used only to contact that endpoint and never logged or sent to us. The extension verifies the endpoint's chain ID before activating it.

These third-party services receive normal network information such as your IP address, request content (for example addresses, transaction data, hashes) and standard browser/HTTP metadata, and process it under their own privacy policies. RPC providers can see which accounts and transactions you query or broadcast. We do not control these third parties.

When you visit a dApp, the extension's content script injects an EIP-1193 provider into the page and announces it via EIP-6963. The provider is invisible to us (there is no QMS server); dApp requests are shown to you in an approval window before any account information, signature or transaction is shared. Read-only blockchain requests from a dApp are forwarded to the selected network's RPC.

## Permissions explained

- `storage`: store the encrypted vault, settings, local transaction history and connected sites.
- `alarms`: auto-lock the wallet and poll pending transaction status after the service worker sleeps.
- `clipboardWrite`: copy your public address when you click the copy button. Recovery phrases and private keys are never copied by the extension.
- Host permissions for configured RPC and explorer API origins: send blockchain/history requests to those endpoints.
- Optional host permissions for custom RPC origins (`https://*/*`, `http://localhost/*`, `http://127.0.0.1/*` are declared as optional; **not granted at install**). When you save a custom RPC URL, the popup asks Chrome for permission for that URL's origin only. Plain HTTP custom RPC URLs are accepted only for localhost/127.0.0.1.
- Site access on `http://*/*` and `https://*/*` (content scripts): required to provide the EIP-1193 provider and EIP-6963 discovery to dApps. The content script cannot read your recovery phrase, private keys, vault or internal wallet messages.
- Privacy mode and transaction replacement/cancellation are local features: they do not add any data collection. Replacement/cancellation broadcasts a new transaction to the same configured RPC endpoint.

## What we never do

- No collection of recovery phrases, private keys, passwords, addresses, contacts or browsing history to our servers (we have none).
- No selling or sharing of data with data brokers or advertisers.
- No remote code loading. All executable code is packaged in the extension.
- No logging of secrets to the console or remote logs.

## Your choices

- Lock the wallet or disable/remove the extension at any time; removing it deletes its local storage (make sure you have your recovery phrase backed up).
- Clear or replace the optional Etherscan API key in Settings.
- Use a custom RPC endpoint in versions that support it.

## Contact

For privacy questions, open an issue in the project repository or contact the publisher listed on the Chrome Web Store listing. (Store publisher contact details must be filled in before submission.)

## Changes

We will update this policy and its “Last updated” date before adding any data collection or new categories of network requests. Material changes will be noted in the release notes.
