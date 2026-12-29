# QMS Wallet — Chrome Web Store 提交材料（M2）

> 状态：草稿，待发布者填写真实联系邮箱/网站并在开发者后台最终确认。所有描述必须与当前 0.1.1 构建一致。

## 1. 基本信息

- 名称：QMS Wallet（最多 45 字符）
- 简短描述（≤132 字符，英文）：`Multi-chain EVM wallet for QMS Testnet and Sepolia: self-custody, EIP-1559, dApp provider, passkey-ready roadmap.`（120 字符）
- 简短描述（中文）：`面向 QMS Testnet 与 Sepolia 的多链 EVM 自托管钱包，支持 EIP-1559、dApp 连接与后量子路线。`
- 类别：Productivity / Developer Tools（以开发者后台可选类别为准）
- 语言：English（默认）、简体中文
- 版本：0.1.1
- 最低 Chrome：111
- 官网/支持：待发布者填写（不得填写虚假地址）
- 隐私政策 URL：发布后指向托管版本的 `docs/privacy-policy.md`（待托管）

## 2. 详细描述（英文草稿）

QMS Wallet is a self-custodial, multi-chain EVM browser wallet built for QMS and the post-quantum transition.

Current release (0.1.x, testnet):
- Create or import a BIP39 recovery phrase (12/24 words); keys are encrypted in the background service worker with PBKDF2-SHA256 (600,000 iterations) and AES-256-GCM.
- Multiple seed-backed accounts and two configured networks: QMS Testnet (chain ID 19480) and Ethereum Sepolia (11155111).
- Send native QMS/ETH with EIP-1559 fees, explicit finality, gas estimation plus a 20% safety buffer, balance checks that include pending transactions, and warnings for new addresses, large transfers and contract calls.
- QMS-aware fee policy: default max fee is 2× the next block's base fee plus priority fee; the wallet does not blindly use `eth_gasPrice` as max fee.
- Transaction history merges explorer transactions and protocol withdrawals (balance changes without a transaction); balances always come from RPC.
- Speed up or cancel a pending transaction with the same nonce at fees at least 10% higher.
- EIP-1193 provider and EIP-6963 discovery for dApps. Every connect, signature and transaction request opens an approval window with origin, network, method, summary, raw parameters, fees and warnings. Lookalike/punycode domains trigger explicit security warnings.
- Privacy mode masks balances and activity amounts until you reveal them for 15 seconds.
- Optional custom RPC per network (including dRPC keys in the URL) and an optional Etherscan V2 API key for Sepolia history. Endpoints are verified (chain ID) before use.
- English-first UI with a simplified Chinese language option (English is the default for new profiles).

Testnet software; not audited. Do not use with real assets. ERC-4337 Passkey smart accounts, Paymaster sponsorship and EIP-7702 are available on QMS Testnet only. No post-quantum verification algorithm is implemented or enabled; the PQ verifier interface waits for QMS's official account-level scheme.

## 3. 单一用途声明

QMS Wallet's single purpose is to act as a self-custodial EVM wallet: generate/import and encrypt keys locally, let the user send transactions and manage accounts across configured EVM networks, and expose an EIP-1193 provider so dApps can request account access, signatures and transactions with explicit user approval.

## 4. 权限理由（Permission justifications）

| Permission | Justification |
|---|---|
| `storage` | Stores the encrypted vault, public account metadata, settings (including an optional Etherscan API key and optional custom RPC URLs that may contain a dRPC key), local transaction records and connected sites. |
| `alarms` | Auto-locks the wallet after the configured idle period and wakes the service worker to poll pending transaction status. |
| `clipboardWrite` | Copies the user's public wallet address when the user clicks Copy. Recovery phrases/private keys are never copied. |
| `host_permissions`: QMS RPC, QMSScan API, Sepolia RPC, Etherscan V2 API | Only hosts needed for the two built-in networks: chain reads, broadcasting and transaction history. |
| `optional_host_permissions`: `https://*/*`, `http://localhost/*`, `http://127.0.0.1/*` | Declared optionally (not granted at install). When the user saves a custom RPC URL, the popup requests access for that URL's origin only. HTTP is accepted only for loopback hosts. |
| Content script site access `http://*/*`, `https://*/*` | Required to provide the EIP-1193 provider and EIP-6963 discovery on dApp pages. The isolated content script relays messages only; it cannot read keys, the vault or internal wallet methods, and the background rejects internal messages from non-extension pages. |

No `tabs`, `webRequest`, `debugger`, `cookies`, `history`, `management` or `<all_urls>` host permission.

## 5. 隐私实践表单（建议填写）

- Does the extension collect or use user data? **No** for developer-operated collection. Data is stored locally only. Requests are sent directly from the user's browser to the configured RPC/explorer endpoints (and custom RPC chosen by the user); those third parties process standard network metadata and blockchain queries under their own policies.
- Is data sold to third parties? No.
- Is data used for purposes unrelated to the single purpose? No.
- Is data used to determine creditworthiness or for lending? No.
- Remote code: **No** — all code is packaged in the extension.
- Privacy policy URL: host `privacy-policy.md` at a stable HTTPS URL before submission.

## 6. 素材清单

| 素材 | 状态 | 位置/说明 |
|---|---|---|
| 图标 128×128 PNG | 已有 | `src/assets/icons/icon-128.png`（由本地脚本生成）；商店另需 128×128 上传件 |
| 截图 1（首页/收款/余额） | 已有 | `docs/screenshots/17-sepolia-funded.png`（640×? 需按商店规格补边/缩放至 1280×800 或 640×400） |
| 截图 2（转账确认/费用） | 已有 | `docs/screenshots/18-sepolia-send-review.png` |
| 截图 3（最终性/活动） | 已有 | `docs/screenshots/20-sepolia-activity-finalized.png`、`docs/screenshots/23-replace-cancelled-finalized.png` |
| 截图 4（dApp 审批 + 钓鱼警告） | 已有 | `docs/screenshots/08-approval-connect.png`、`docs/screenshots/10-approval-send-tx.png` |
| 截图 5（创建/备份） | 已有 | `docs/screenshots/01-welcome.png`、`docs/screenshots/02-backup-word.png` |
| 商店截图成品 | **待制作** | 当前截图为 440×760 弹出页原图；提交前需按 Chrome 商店要求的尺寸排版（如 1280×800，不能只是缩放模糊图），并确保使用的是真实扩展截图 |
| 小型宣传图 440×280 | **待制作** | 可用本地图标 + 文案生成，不夸大功能 |
| 顶部宣传图 1400×560 | **待制作** | 可选；若做，需与当前测试网能力一致 |
| 发布者联系信息 / 官网 | **待填写** | 开发者后台要求；不得使用虚构信息 |
| 托管隐私政策 URL | **待完成** | 将 `docs/privacy-policy.md` 发布到稳定 HTTPS 页面（补联系信息后） |
| 测试说明（给审核） | 见下 | 开发者后台 Review instructions |

审核测试说明草稿：

> QMS Wallet is a testnet wallet. Click the toolbar icon, choose "Create a new wallet", set a password (≥8 chars), reveal the 12 words one at a time, and enter the 3 challenged words to finish backup. Use Receive to copy the address; QMS Testnet ETH/QMS is available from the listed faucet after a Cloudflare check, or any funded testnet account can send test QMS. Sepolia is available in the network selector. To test dApp requests, open any page that calls EIP-6963 / EIP-1193 (`eth_requestAccounts`, `personal_sign`, `eth_sendTransaction`); each opens an approval window. No mainnet assets or production services are involved.

## 7. 提交前检查清单

- [x] 构建产物不含测试助记词/私钥、sourcemap 或 `.secrets`
- [x] `npm run audit` 通过（权限、CSP、无远程代码、无内联脚本）
- [x] `npm audit --registry=https://registry.npmjs.org` 为 0 vulnerabilities
- [x] store zip 生成并记录 SHA-256（`docs/m2-package.json`）
- [x] 隐私政策更新了自定义 RPC、可选 host 权限、隐私模式与替换/取消
- [ ] 发布者联系信息、官网/隐私政策托管 URL 填写
- [ ] 商店尺寸截图与宣传图制作（使用真实扩展截图）
- [ ] 上传 zip 到 Chrome Web Store 开发者后台并通过审核（需要发布者账号，代理无法代做）
