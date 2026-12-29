# QMS Wallet — M2 阶段报告（加固与可发布）

日期：2026-12-28（UTC）  
版本：0.1.0  
状态：**M2 工程项完成**；Chrome Web Store 实际提交仍需发布者账号、联系信息/托管 URL 与商店尺寸宣传素材（见 §6）。

## 1. 本阶段完成内容

### WP1 替换 / 取消待确认交易
- 仅允许同一账户、`pending` 状态、本地发起的交易；需要原交易有 hash 且不是外部历史记录/提款。
- 取消 = 同 nonce 向自己转 0、`data=0x`；加速 = 同 nonce、原 to/value/data。
- 费用规则：
  - 新 `maxPriorityFeePerGas` ≥ `ceil(old × 1.10)`；
  - 新 `maxFeePerGas` ≥ `ceil(old × 1.10)`；
  - 同时通过当前网络的 `maxFee ≥ nextBaseFee + priority` 校验；加速默认 `maxFee ≥ 2×nextBase + priority`。
  - 默认新费用 = `max(网络当前推荐, 原费用 +10% 向上取整)`；用户可在面板中修改后“重新计算”，不满足 +10% 时返回 `REPLACEMENT_FEE_TOO_LOW`。
- 每次替换都重新 `eth_estimateGas` 并 +20%；余额检查排除被替换的旧交易预留，避免重复占用；用户 gasLimit 不得低于缓冲后的估算值。
- 广播成功后旧记录标记 `replaced`（加速）或 `cancelled`（取消），并写入 `replacedBy`；新记录 `replaces=旧 hash`，状态仍从 `pending → included → finalized` 走最终性流程。
- `replacement underpriced` 映射为 `REPLACEMENT_UNDERPRICED`；`nonce too low` 映射为 `NONCE_CONFLICT`。
- UI：活动详情对 pending 记录显示“加速 / 取消”；面板显示模式、原交易、原费用、最低要求、新费用输入、warning 与“签名并广播替换交易”；广播后新记录进入列表。
- 相关文件：`src/background/tx-service.ts`（`bumpReplacementFee`、`prepareReplacement`、`replaceTransaction`）、`src/background/index.ts`（`tx.replacementQuote`/`tx.replace`）、`src/popup/main.tsx`、`src/shared/protocol.ts`、`src/shared/types.ts`。

### WP2 自定义 RPC / dRPC key
- 设置页为每条内置链提供自定义 RPC 输入、保存、恢复内置 RPC。
- URL 规则（`src/shared/rpc-url.ts`）：仅允许 `https`；`http` 仅允许 `localhost` / `127.0.0.1` / `[::1]`；拒绝 URL 内嵌用户名密码与 fragment；允许查询参数（可包含 dRPC key）；URL ≤2048 字符。
- 保存前：
  1. popup 在用户点击事件中调用 `chrome.permissions.request({origins:[originPattern]})`，只为该源申请可选 host 权限；用户拒绝则报 `RPC_PERMISSION_DENIED`，不保存；
  2. background 重新校验 URL，向该端点请求 `eth_chainId`（8s 超时），必须等于目标链 ID 才写入 `settings.rpcOverrides[chainId]`；不可达/链 ID 不符分别返回 `RPC_CHECK_FAILED` / `RPC_CHAIN_MISMATCH`。
- 生效范围：所有余额、费用/估算、广播、回执轮询、活动刷新、provider 只读代理、交易发送均通过 `resolveChain(chain, settings)` 使用当前自定义 RPC；历史 API 仍使用配置的浏览器 API 源。
- 清除自定义 RPC 后恢复内置 URL，并尝试移除不再需要的可选 origin 权限。
- dRPC key 仅作为用户输入 URL 的一部分保存在本地；不写入日志、错误消息、构建产物或 E2E 输出（E2E 的 mock URL 无真实 key）。
- Manifest 增加 `optional_host_permissions: ["https://*/*", "http://localhost/*", "http://127.0.0.1/*"]`；安装时**不会**授予，仍无 `<all_urls>` host 权限；生产 host_permissions 仍为 4 个 HTTPS 源。
- 相关文件：`src/shared/rpc-url.ts`、`src/background/store.ts`、`src/background/index.ts`、`src/popup/main.tsx`、`src/shared/protocol.ts`、`src/manifest.json`、`scripts/audit.mjs`。

### WP3 隐私模式
- 设置页“隐私模式”开关（`settings.privacyMode`，本地持久化）。
- 开启后：
  - 首页余额显示 `••••••`，点击“显示 15 秒”后显示，15 秒自动重新遮罩；可随时“立即隐藏”。
  - 首页最近活动与活动页的金额、详情中的 value/fee 同步遮罩；活动页提供独立的显示/隐藏按钮。
  - 活动列表保留交易方向、状态、hash、地址等非金额信息；不影响链上行为或后台签名。
- 相关文件：`src/background/store.ts`、`src/background/index.ts`（settingsView/updateSettings）、`src/popup/main.tsx`、`src/popup.css`、`src/shared/i18n.ts`。

### WP4 多语言与 UI
- 新增文案（中/英）覆盖：隐私模式、自定义 RPC、替换/取消、全部新增错误码。
- i18n 单测仍强制 en/zh key 集合一致、非空、占位符一致（当前 71 个单测全部通过）。
- 活动/替换面板新增样式；设置页新增隐私开关与按链的 RPC 设置块。

### WP5 打包与商店材料
- `npm run package` = `npm run build && npm run audit && node scripts/package.mjs`。
- `scripts/package.mjs` 使用 Node 内置 zlib 手写 ZIP（无新增依赖）：zip 根目录直接是 `manifest.json`，排除 `.map` 与 `.secrets`；写出 `docs/m2-package.json`（文件列表、大小、SHA-256、权限清单）。
- 当前产物：`artifacts/qms-wallet-0.1.0.zip`
  - M2 阶段记录：14 个文件，281,864 字节，SHA-256 `84fd55f8162a78a9ca300a429fbc715d5b8bb3ef1bf3b6690eb9e0b48987dc3b`
  - **M3 完成后**：320,814 字节，SHA-256 `52377d0cdc735dc48742ef690395e2813d8678558bfde68e1fce745c95ccf30c`
  - **M4 完成后再次重建并覆盖**：321,171 字节，SHA-256 `6e69d6957c1be5e67c50b5e132e1185bff84c676d675391da174878278125803`（最新值以 `docs/m2-package.json` 与 `docs/m4-report.md` 为准）
  - 解压到独立目录后 `manifest.json` 位于根，静态审计再次 PASS（解压副本审计后已恢复对 `dist/` 的审计记录）。
- `docs/privacy-policy.md` 已更新：自定义 RPC/ dRPC key、可选 host 权限、隐私模式与替换/取消说明。
- `docs/m2-store-listing.md`：名称/简短描述/详细描述、单一用途声明、逐项权限理由、隐私实践表单建议、审核测试说明、素材清单与提交前检查表。

### WP6 安全复查
- `npm audit --registry=https://registry.npmjs.org`：**0 vulnerabilities**（全量依赖，包括 devDependencies）。此前 `solc → tmp@0.2.6` 的 high 公告已通过 `overrides.tmp=0.2.7` 修复；`solc` 仍为 0.8.39，M0 合约验证记录不受影响。
- `npm run audit`：**11 项全部 PASS**（`docs/m1-audit-results.json`）：最小权限、无 tabs/webRequest/<all_urls>、host 仅 HTTPS、QMS RPC host、可选 host 范围、content scripts 仅 http/https、CSP self-only、无远程代码/eval、HTML 无内联/远程脚本、无测试助记词/私钥/secret 路径、无高风险权限。
- 新增单测：`rpc-url.test.ts`（7 条，HTTPS/HTTP loopback/凭据/fragment/长度/端口匹配模式）与 `replacement.test.ts`（3 条，+10% 向上取整边界）。
- 说明：`solc` 的 `tmp` 覆盖仅影响构建工具链，不进入扩展产物。

## 2. 测试结果

运行环境：Windows，Node v22.23.2，npm 12.0.2，Playwright Chromium 1260，viem 2.58.15。

| 命令/项目 | 结果 |
|---|---|
| `npm run typecheck` | 通过（0 error） |
| `npm test` | **10 个测试文件 / 71 个用例全部通过**（新增 rpc-url、replacement） |
| `npm run build` | 通过 |
| `npm run audit` | **AUDIT PASS**（11 项） |
| `npm audit --registry=https://registry.npmjs.org` | 0 vulnerabilities |
| `npm run e2e` | **PASS**（真实扩展 + mock EVM；新增 M2 流程见下） |
| `npm run e2e:live` / `e2e:live:sepolia` | M1 阶段已通过并保留结果；M2 未重复消耗真实测试币（M2 新功能仅 mock E2E） |
| `npm run package` | 通过，zip 与 SHA-256 记录完成 |

### 2.1 Mock 扩展 E2E 新增步骤（`docs/m1-e2e-results.json`）

本次通过的步骤序列（共 20 步）：

```
mock-services-started | e2e-build-complete | extension-loaded | welcome-screen
vault-created-backup-started | backup-confirmed | multi-account-add-rename-select
receive-address | mock-funded-account | wallet-send-broadcast | wallet-send-finalized
eip6963-provider-discovered | dapp-connected | dapp-personal-sign-verified
dapp-send-transaction-finalized | dapp-reject-4001 | provider-whitelist-rejects-internal-method
custom-rpc-save-balance-clear | privacy-mode-mask-and-reveal | replace-cancel-finalized
```

M2 新步骤细节：

1. **custom-rpc-save-balance-clear**：测试脚本启动一个本地 RPC 代理（`http://127.0.0.1:<port>/rpc`）转发到 mock 节点；在设置页输入该 URL 保存。E2E 构建将 `http://127.0.0.1/*` 作为已授予 host（仅测试构建，生产 manifest 不含），因此可选权限请求自动通过。UI 显示 `Custom RPC active` 即表示 background 已用该端点校验 `eth_chainId=19480` 并保存；切回首页余额仍从该自定义 RPC 成功加载；随后“恢复内置 RPC”成功。**生产构建中的真实 permission 弹窗路径未由自动化点击确认（见已知限制）。**
2. **privacy-mode-mask-and-reveal**：设置页勾选隐私模式 → 首页余额显示 `••••••`（截图 `21-privacy-mode.png`）→ 点击“显示 15 秒”后显示数值 → 设置页关闭隐私模式。活动列表金额遮罩逻辑由同一 props 路径覆盖，未单独逐步点击。
3. **replace-cancel-finalized**：
   - 测试脚本通过 mock 管理端点 `/admin/hold` 暂存广播（mempool 模式，模拟 pending 窗口）；
   - 扩展发送 0.02 QMS 到已有收款地址，原交易 hash `0x9bc1dc2e…273fef` 保持 pending；
   - 打开活动详情 → “取消交易” → 面板显示：原费用 `1 / 3 gwei`、最低要求 `1.1 / 3.3 gwei`、gas `21000 → 25200 (+20%)`（截图 `22-replace-panel.png`）；
   - 确认替换：新交易 hash `0x343e8d16…fbe9240`，同账户同 nonce，向自己转 0；mempool 用 +10% 费用替换原交易；
   - 释放 hold 后新交易入块并 finalized；UI 中新交易显示 `Self · 0 QMS · Finalized`，原交易显示 `Cancelled`（截图 `23-replace-cancelled-finalized.png`）；mock 节点中只存在新 hash，收款方余额未变化。
4. 此前 M1 的 mock E2E 步骤继续全部通过：多账户添加/重命名/切换、真实扩展内创建→备份→收款→转账→finalized、EIP-6963、连接、personal_sign 验签、dApp 发送 finalized、拒绝 4001、内部方法 4200。

### 2.2 本轮 E2E 关键值

- mock 测试钱包：`0xD764aF61dBECA2551E376bA7c4aA492531Fb7397`
- 普通转账：`0x38444d79…96fada`；dApp 转账：`0xd89581a5…97b4a2`
- 取消替换：原 `0x9bc1dc2e89673874cfa7d718b3965a9cda77f86ceea75ade4c5623c166273fef` → 新 `0x343e8d1617512fd2920deeb31082aa49958c9178edb249d9f3cd07dd7fbe9240`
- 控制台错误：`[]`

## 3. 合并/兼容性说明

- M1 的 QMS Testnet / Sepolia live 验收结果与截图 11–20 未被覆盖；M2 重建后的 `dist` 仍通过同一套审计与 mock E2E。
- `WalletState.settings` 新增 `privacyMode`、`rpcOverrides`；`SettingsPatch` 新增可选字段，旧消息仍兼容。
- 历史 API（QMS QMSScan、Sepolia Etherscan V2）不随自定义执行 RPC 改变；自定义 RPC 只替换执行层 JSON-RPC 端点。
- M0 探针、审计结果等文件仍保留在 `docs/`。

## 4. 自测步骤（M2 新增）

```powershell
cd qms-wallet
npm ci
npm run typecheck
npm test
npm run build
npm run audit
npm run e2e
npm run package
```

### 4.1 自定义 RPC

1. `chrome://extensions` 加载/刷新 `dist`（或解压 `artifacts/qms-wallet-0.1.0.zip` 后加载解压目录）。
2. 解锁 → 设置 → “自定义 RPC 端点” → 在 QMS Testnet 输入一个可用的 HTTPS RPC（可带 `?dkey=...`）。Chrome 应弹出仅针对该源的主机权限请求；允许后保存。若端点不可达或返回的 `eth_chainId` 不是 19480，应显示错误且不保存。
3. 回首页确认余额来自新 RPC（`toPublicChain.rpcHost` 会更新）；再回设置点“恢复内置 RPC”，余额应从内置 RPC 正常加载。
4. 检查扩展 Service Worker 控制台/弹窗无包含完整 URL 或 dRPC key 的日志。

> 注意：自动化 mock E2E 通过预授予的 localhost host 覆盖了保存/校验/切换/清除逻辑；真实 Chrome 中首次保存自定义源时的权限弹窗需按上述步骤人工确认一次。

### 4.2 隐私模式

1. 设置中勾选“隐私模式”。
2. 首页余额与活动金额变为 `••••`；点击“显示 15 秒”后显示，15 秒后重新遮罩。
3. 关闭隐私模式后显示恢复；重启 popup/重新打开后设置仍保留。

### 4.3 替换/取消（QMS Testnet 手工自测建议）

1. 在 QMS Testnet 用低 priority fee 发一笔交易（或网络拥堵时），在其仍为 Pending 时打开活动详情；
2. 点击“取消交易”，核对面板：同 nonce、向自己转 0、最低费用为原费用 +10%、gas 为含 20% 余量的估算；
3. 确认后新交易应替换原交易；原记录变为 `Cancelled`，新记录待确认 → 入块 → Finalized；若提示 `REPLACEMENT_UNDERPRICED`，提高 priority/maxFee 后“重新计算”再试。
4. 加速流程相同，目标为原收款方与原金额。

## 5. 已知限制 / 未在 M2 完成

1. **替换/取消仅在 mock E2E 验证**，尚未在 QMS Testnet / Sepolia 真实网络各做一笔；需要 pending 窗口（网络拥堵或外部临时暂停打包），适合下一次人工/脚本真实验收。
2. **自定义 RPC 的可选权限弹窗**未在自动化中真实点击：E2E 通过预授予 host 绕开浏览器级弹窗；生产逻辑与权限审计已就绪，但提交前应按 §4.1 在真实 Chrome 手工确认一次。请求权限时使用的是“协议 + 主机名 + `/*`”模式（Chrome host 模式不包含端口，匹配该主机所有端口）。
3. **历史 API 不随自定义 RPC 替换**；dRPC 高配额节点可改善执行层限流，但浏览器历史仍依赖 QMSScan/Etherscan（或未来可配置的 Blockscout）。
4. **商店素材未成品化**：现有 23 张截图为 440×760 弹出页原图，Chrome 商店所需 1280×800/640×400 排版截图、宣传图、发布者联系信息与隐私政策托管 URL 需发布者账号/设计步骤完成；`docs/m2-store-listing.md` 已列出清单和文案。
5. 其他 M1 遗留限制仍在：EIP-712 缺页面 E2E、二维码为本地占位、自动锁定分钟级、钱包内直发仅原生资产。
6. M3/M4 未开始：无 ERC-4337、Passkey、Paymaster、PQ 验签实现。

## 6. 退出 M2 的判定

- 工程能力与发布包：完成（见 §1–§2、`artifacts/qms-wallet-0.1.0.zip`、审计与 E2E 结果）。
- 实际 Chrome Web Store 提交：**未完成**，依赖发布者账号、真实联系信息/隐私政策托管、商店尺寸宣传素材以及提交后审核；这些不能由代理伪造。
- 建议下一步：发布者补齐商店素材并手工验证 §4.1 权限弹窗 → 提交审核；同时可启动 M3 的 QMS Testnet EntryPoint v0.8 / bundler / Paymaster 实测与合约实现。
