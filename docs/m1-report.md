# QMS Wallet — M1 阶段报告（EOA 多链钱包 MVP）

日期：2026-12-28（UTC）  
版本：0.1.0（M1，未审计，测试网软件）

## 1. 结论

M1 的核心功能已实现并通过自动化验证；**QMS Testnet 与 Ethereum Sepolia 两条链的真实转账验收均已通过并达到 finalized**。Sepolia 验收使用用户提供 Sepolia 测试 ETH 的导入测试钱包完成：真实广播 0.01 ETH，UI 对该 hash 显示 `Finalized`，独立 RPC 校验 `finalized` 高度已覆盖入块高度。所有链上结果均来自实测，无伪造或模拟数据混入 live 结果。

| 验收项 | 状态 | 证据 |
|---|---|---|
| 创建/导入助记词、强制备份确认、解锁/锁定、自动锁定 | 通过 | 单测 + Playwright E2E（创建→备份确认；锁定→解锁） |
| 多账户、多链切换 | 通过 | mock E2E 覆盖添加账户（派生 index 1）→重命名为 Savings→切回 Account 1；live 测试验证 QMS→Sepolia 切换与锁定/解锁后地址不变 |
| QMS Testnet 与 Sepolia 默认内置、数据驱动 | 通过 | `src/shared/chains.json`、`chains.ts` 测试；manifest hosts 由配置生成 |
| 收款、EIP-1559 转账、QMS 费用/gas/finality 处理 | 通过 | 64 个单测 + mock E2E + QMS 真实 finalized 转账 |
| 余额、交易历史、无交易余额变化（withdrawals） | 通过（Sepolia 需可选 API key） | 单测 + QMS live 活动列表（真实 QMSScan 数据）；Sepolia 无 key 时降级为本地记录 |
| EIP-1193 + EIP-6963、连接/个人签名/EIP-712/发送、拒绝流程 | 通过 | Playwright mock E2E：发现、连接、personal_sign 验签、发送并 finalized、拒绝 4001、内部方法 4200；EIP-712 由 keyring 单测覆盖签名验证，未在页面 E2E 点击 |
| 安全：vault、权限、CSP、无远程代码、无秘密日志 | 通过（静态审计） | 单测、`npm run audit`；详见 §4 |
| Playwright 加载真实扩展：创建→收款→转账→确认 | 通过 | `docs/m1-e2e-results.json`、`docs/screenshots/` |
| QMS Testnet 真实转账并 finalized | **通过** | 交易 `0xeb17e575…cf556`，块 242111，finalized 242112；`docs/m1-live-qms-results.json` |
| Sepolia 真实转账并 finalized | **通过** | 导入测试钱包 `0xAD7c…B9b5`，发送 0.01 ETH：`0x77311cec…e8e14a`，块 12430644，finalized 12430653；`docs/m1-live-sepolia-results.json`，截图 16–20 |

## 2. 交付内容

### 应用入口

- `src/background/`：Service Worker
  - `vault.ts`：PBKDF2-SHA256 600,000 + AES-256-GCM（AAD 绑定 vaultId）+ 版本化格式；密码策略。
  - `keyring.ts`：BIP39/BIP32 `m/44'/60'/0'/0/{index}`；内存解锁、签名、锁定清空；不向 UI 暴露私钥。
  - `index.ts`：UI 消息路由、provider 端口与白名单、审批队列/窗口、自动锁定 alarm、密码退避、余额、交易与活动。
  - `tx-service.ts`：EIP-1559 费用、模拟/估算 + 20%、nonce 合并、签名广播、状态轮询、错误映射。
  - `history.ts`：Blockscout v2 交易 + withdrawals 合并；Etherscan V2 适配；本地记录优先去重；空 body/429/5xx 降级。
  - `rpc.ts`、`store.ts`：RPC 错误类型、`chrome.storage.local` 封装。
- `src/content/`：`content.ts` 隔离世界 relay；`inject.ts` MAIN world EIP-1193 provider + EIP-6963 宣告。
- `src/popup/`、`src/approval/`：React 19 + TypeScript strict UI；二维码占位使用本地图标（M1 未引入远程二维码库）。
- `src/shared/`：`chains.json`、`chains.ts`、`types.ts`、`protocol.ts`、`phishing.ts`、`i18n.ts`（中/英全量 key 对等）、`format.ts`、`errors.ts`、`ui-client.ts`。
- `packages/sdk/`：`@qms-wallet/sdk` 纯 TS 费用/gas/finality 数学，无私钥逻辑。
- `packages/contracts/src/M0Probe.sol`：M0 探测合约（已验证）；M3 合约仅设计草案，未实现。
- `scripts/`：`build.mjs`、`make-icons.mjs`、`audit.mjs`、`m0-probe.mjs`、`m0-funded.mjs`、`fund-test-wallet.mjs`。
- `test/unit/`：8 个测试文件，64 个用例。
- `test/e2e/`：`mock-server.mjs`（仅 E2E 的本地 EVM）、`run-e2e.mjs`、`run-live-qms.mjs`。

### 安全相关实现要点

- manifest：`permissions` 仅 `storage`、`alarms`、`clipboardWrite`；`host_permissions` 仅 4 个 HTTPS 源（QMS RPC、QMSScan API、Sepolia RPC、Etherscan API）；无 `tabs` / `webRequest` / `<all_urls>` / `debugger` 等。
- `content_scripts.matches` 为 `http://*/*`、`https://*/*`，用于向 dApp 注入 EIP-1193/6963 provider；商店会显示“读取和更改所有网站数据”的站点访问提示。这是 provider 功能的必要权限，已在 README/隐私政策中如实说明；content script 不接触私钥，也不拥有任何钱包内部方法。
- CSP：`script-src 'self'; object-src 'self'; base-uri 'none'; frame-ancestors 'none'`；HTML 无内联脚本/事件处理器；bundle 无 `eval`、`new Function`、`importScripts`、远程 JS。
- 后台只接受来自本扩展页面（`sender.id` 为本扩展且 `sender.url` 是本扩展页面）的内部 UI 消息；content script 因 `sender.url` 为网页 URL 被拒绝。
- dApp 请求只通过 `qms-provider` 端口到达后台；origin 由 `port.sender` 推导，不信任页面传入。方法白名单之外的请求一律返回 4200；`eth_sign`、`eth_signTransaction`、`eth_sendRawTransaction`、内部 `vault.*`/`wallet.*` 均不可达。
- 待审批请求在后台保存原始 provider 请求 id 与展示视图；响应使用原始 id。审批窗口关闭/端口断开/锁定均会拒绝待处理请求并返回 4001/4100。
- 钓鱼检测：punycode 解码、混合文字/形似字符、受保护品牌 skeleton（含 `qms-finance.com`、`qms.finance.evil.com`、`app-qms.finance` 等）；block 级警告必须显式勾选后才可批准。已知限制：本地规则列表不是完整威胁情报。
- 助记词边界：创建时后台生成并加密，备份和设置复核都通过能力会话按索引读取，后台从不向 popup/content 发送私钥，也不提供一次性返回完整助记词的接口。备份页提供**安全模式**（逐词读取并显示）与**完整模式**（通过同一逐词接口读取并在当前备份视图内临时汇总显示）；切换方式、进入核对或完成备份会清除当前视图中的词表，核对仍必须完成。用户导入时自己在 popup 输入助记词并一次性发给后台加密，随后清空表单状态。多钱包版本将每个独立助记词分别加密后存放在钱包集合中；添加钱包会重新验证当前密码，解锁时仅在后台 Service Worker 内存中保存助记词映射供切换使用，锁定、Service Worker 挂起或切换校验失败都会清除；旧版单保管库会一次性迁移并删除旧键。
- 自动锁定：默认 15 分钟（可选 1/5/15/30/60）；每次解锁后/敏感操作刷新 `chrome.alarms`；alarm 触发时清空 keyring、备份/显示会话并拒绝待审批请求。Service Worker 被回收也等价于锁定。
- 密码退避：第 5 次失败起延迟 5s，指数增长上限 5 分钟；`unlock` 与 `startReveal` 都计入；成功重置。
- 交易安全：估算失败直接阻断（不发送）；gas limit 必须 ≥ `ceil(estimate × 1.2)`；默认 `maxFee = 2 × 下一块 baseFee + priority`；低于推荐余量给警告，低于 `nextBaseFee + priority` 直接拒绝；余额检查包含本笔与本地 pending/included 预留；新地址/大额/合约调用/未知 calldata 警告；`eth_gasPrice` 不用于 `maxFee`；type 3 不会构造。
- 最终性：仅用 `eth_getBlockByNumber('finalized')`；状态 `pending → included → finalized`，回滚的 included 交易标记 `reverted`；无倒计时。公开 dRPC 的瞬时 receipt/finalized 滞后通过继续轮询处理。

## 3. 测试与验证结果

运行环境：Windows，Node v22.23.2，npm 12.0.2，Playwright Chromium 1260（`playwright-core` 1.66.1），viem 2.58.15。

| 命令 | 结果 |
|---|---|
| `npm run typecheck` | 通过（0 error） |
| `npm test` | **8 个测试文件，64 个用例全部通过** |
| `npm run build` | 通过；生成 `dist/`，manifest hosts 为 4 个 HTTPS 源 |
| `npm run audit` | **AUDIT PASS**（10 项静态检查，`docs/m1-audit-results.json`） |
| `npm audit --registry=https://registry.npmjs.org` | `found 0 vulnerabilities`（全量依赖；默认镜像的 npm audit 端点未实现，已改用官方 registry；通过 `overrides.tmp=0.2.7` 修复了 `solc` 构建工具链的 `tmp` 漏洞） |
| `npm run e2e` | **PASS**，`docs/m1-e2e-results.json`，截图 01–10 |
| `npm run e2e:live` | **PASS（QMS Testnet）**，`docs/m1-live-qms-results.json`，截图 11–15 |
| `npm run e2e:live:sepolia` | **PASS（Ethereum Sepolia）**，`docs/m1-live-sepolia-results.json`，截图 16–20 |

### 3.1 Mock E2E（真实扩展 + 本地 EVM，仅测试网逻辑）

脚本加载 `dist-e2e` 到 Chromium，不 mock 扩展 API；本地 RPC 使用 1 gwei base fee、1 gwei priority，验证：
- 创建钱包→逐词备份→确认→进入主界面；
- 添加第二个账户（BIP44 index 1）→ 重命名为 `Savings` → 切回 `Account 1`；
- 收款页地址 → mock 节点入金 10 QMS → 首页显示 10 QMS；
- 发送 0.5 QMS：估算 21000 → 限值 25200；费用展示 `Est. fee 0.0000504`、`Max total 0.5000756`；新地址警告 + 勾选；广播；活动记录 `finalized`；
- EIP-6963 发现 `QMS Wallet`（`io.qms.wallet`）；连接审批 → 返回账户；
- `personal_sign` 审批 → `verifyMessage` 通过；
- dApp `eth_sendTransaction` 审批 → tx finalized，收款方余额从 0.5 增至 0.6；
- 拒绝 → 页面收到 `code 4001`；`vault.create` 等内部方法 → `code 4200`。

每次运行都会生成新的测试钱包，因此地址和 hash 会变化；最近一次成功运行见 `docs/m1-e2e-results.json`（账户 0 地址 `0x32a3E6Bc6a30a0B5355605c08d051a3a46959dF8`，钱包转账 `0xb366f88f…0747cd`，dApp 转账 `0x03133cf0…053fd8`，控制台错误 `[]`）。

### 3.2 QMS Testnet 真实运行

脚本构建生产 `dist`，加载真实扩展；用 M0 探针账户在真实 QMS Testnet 给扩展生成的新钱包转入 0.2 QMS（funding tx 已 finalized），再从 UI 发送 0.05 QMS 到普通测试地址 `0x70997970C51812dc3A010C7d01b50e0d17dc79C8`：

- 扩展地址：`0xF71601297a455C0e72b5c14b50Eb54dd206D3f0C`
- 入金 hash：`0xa6bb3257c0a859dc9bd7179ee4ddd1e9b0e8bc713d2fad484a934c4212acca9c`（块 242106，finalized 242106）
- 钱包发送 hash：`0xeb17e5757bf8b72bbca470bb017a1bbea35ca900ead2e028df8076a61edcf556`
  - 块 **242111**，RPC `finalized` 块 **242112**；`status=0x1`；`gasUsed=21000`；`effectiveGasPrice=0x66a36a9`（107,624,105 wei）
  - UI 活动列表对**该 hash** 显示 `Finalized`（截图 `docs/screenshots/14-live-qms-activity-finalized.png`）；同样的 finalized 状态来自本地轮询，不依赖倒计时。
  - 该交易发送前 UI 显示新地址警告（本地记录中无该收款地址）并正常估算/计费。
- 锁定/解锁往返成功，地址不变；随后切换到 Sepolia，UI 显示 `0 ETH` 与降级提示（无 Etherscan key 时仅本地记录），证明切链后不会串用 QMS 活动（修复了开发过程中发现的跨链异步竞态，见 §5）。
- 控制台错误：`[]`。

**说明**：每次 live 运行使用新的临时钱包并转入 0.2 QMS；开发过程中为修正测试脚本/UI 竞态而重复运行过数次，失败或修正前运行留下的临时钱包没有保留 profile，其余额不可找回（均为测试网资产）。截至最后一次运行，探针地址约 **8.6 QMS**。

### 3.3 Ethereum Sepolia 真实运行（`npm run e2e:live:sepolia`）

用户在外部钱包向专用测试账户 `0xAD7c62f3FfD4baD6a775F55C3Bc5f888f172B9b5` 转入 0.05 Sepolia ETH。脚本构建生产 `dist`、加载真实扩展，在全新 profile 中通过**导入助记词**恢复该账户，随后切换 Sepolia 并完成真实转账：

- `eth_chainId` 实测 `0xaa36a7`（11155111）；RPC 读取余额 0.05 ETH；导入地址与预期一致；UI 显示 `0.05 ETH`。
- 发送 `0.01 ETH` 到 `0x000000000000000000000000000000000000dEaD`：
  - 交易 hash：`0x77311cec20f8d06f1c64c40c902459257e3de5de484cce903dca204311e8e14a`
  - 区块 **12430644**，`status=0x1`，`gasUsed=21000`，`effectiveGasPrice=0xde6cc`（911,052 wei = 0.000911052 gwei）
  - 独立 RPC 校验 `finalized` 高度达到 **12430653**（≥ 12430644）
  - 扩展活动列表对**该 hash** 显示 `Finalized`（截图 `docs/screenshots/20-sepolia-activity-finalized.png`）；从广播 15:08:22 UTC 到该 UI 记录 finalized 15:23:15 UTC，用时约 **14 分 53 秒**（符合 Sepolia 两 epoch 最终性量级，无倒计时）。
  - 发送后测试钱包余额 `0.039999980867908 ETH`（0.01 ETH + 约 0.000000019132092 ETH 手续费），收款方余额增加 0.01 ETH。
- Sepolia 公共 Blockscout API 对服务端请求返回 Cloudflare 403；Etherscan V2 无 key 返回 `Missing/Invalid API Key`。因此使用 Etherscan V2 作为 Sepolia 历史提供者，API key 为可选设置；本次未设置 key，UI 显示“历史接口不可用，仅显示本地记录”提示，但本地记录、余额与 finalized 状态均正常（截图 20）。
- 测试中发现常见地址 `0x70997970C51812dc3A010C7d01b50e0d17dc79C8` 在 Sepolia 上已被 EIP-7702 委托给会在普通转账时 revert 的代码，钱包按设计阻断（`eth_estimateGas` 回滚，未广播）；改用无代码的 `0x…dEaD` 后成功。这验证了“估算失败不允许当作成功发送”的路径。

## 4. 测试过程中发现并修复的问题

1. **浏览器中 `Buffer` 未定义**：`keyring.ts` 用 Node `Buffer` 转十六进制私钥，导致浏览器创建钱包报错；改为 viem `bytesToHex`。单元测试在 Node 下无法发现，E2E 才暴露。
2. **审批响应误用审批 id**：后台用审批请求 id 而非 dApp 原始 provider 请求 id 回复，导致连接/签名请求 Promise 永不返回；修复为 `PendingRecord.providerRequestId`，所有响应/拒绝/超时/窗口关闭路径统一使用原始 id。E2E 覆盖连接、签名、发送、拒绝。
3. **最高总成本重复计入金额**：`maxFeeWei` 字段实际含 value，UI 又加一次 value，显示成 1.0000756 而非 0.5000756；拆分 `maxFeeWei` 与 `maxTotalCostWei`，发送页/审批页统一使用后者；E2E 断言修复。
4. **切链后旧活动响应覆盖新链**：慢的 QMS 历史请求晚于 Sepolia 请求返回，导致 Sepolia 首页错误显示 QMS 活动并标成 ETH；加入请求序号（仅应用最新请求结果）与切链清空旧列表，live 复测显示 Sepolia 空历史与提示。
5. **dRPC 负载均衡瞬时滞后**：同一时刻不同 dRPC 后端可能对刚广播的 hash 返回 `receipt=null` 或较旧的 finalized 高度；钱包轮询自然重试；测试脚本加入短暂重试。这不是链上失败，但说明不能把一次 null/滞后当作交易丢失。
6. **测试收款地址选择**：最初把 0.05 QMS 发回 M0 探针地址，因其已被 EIP-7702 委托给无 `receive/fallback` 的 `M0Probe`，`eth_estimateGas` 正确回滚并阻断了发送；改用普通地址。该现象也提醒：委托账户接收普通转账取决于委托实现。
7. 钓鱼测试补充了 `app-qms.finance`、`qms.finance.login.evil.example` 等规则；协议白名单测试确认内部方法不可达。
8. **Keyring 可被调用方要求签 type 3**：单元测试发现 `keyring.signTransaction` 会把 `type: 'eip4844'` 直接交给 viem，虽钱包业务代码从不构造，但纵深防御不足；现改为 M1 仅允许 `eip1559`，并新增 EIP-1559 序列化/恢复地址/拒绝 type 3 的单测（测试数 61→64）。
9. **Sepolia 测试收款地址也已被 EIP-7702 委托**：`0x7099…79C8` 在 Sepolia 上带有委托代码，普通 ETH 转账的 `eth_estimateGas` 返回 `execution reverted`；钱包正确阻断发送。换用无代码地址后 Sepolia 真实转账通过。该发现同时验证了估算失败阻断路径在真实网络有效。
10. **构建工具链依赖漏洞**：`npm audit` 发现 `solc` 引入的 `tmp@0.2.6` 有 high 级公告；通过 `overrides.tmp=0.2.7` 修复后全量依赖审计为 0 vulnerabilities。

## 5. 自测步骤（可直接照做）

### 5.1 构建与加载

```powershell
cd qms-wallet
npm ci
npm run typecheck
npm test
npm run build
npm run audit
```

Chrome 打开 `chrome://extensions` → 开启开发者模式 → “加载已解压的扩展程序” → 选择 `qms-wallet/dist`。点击工具栏 QMS Wallet 图标打开 popup。

### 5.2 手工功能自测（QMS Testnet）

1. 若已有旧版 M0 测试钱包，建议在全新 Chrome profile 中测试；点击“创建新钱包”，设置 ≥8 位密码，逐词查看 12 个助记词并抄写，完成 3 个挑战词确认。
2. 首页切到 QMS Testnet，进入“收款”，复制地址；从水龙头（需人工完成 Turnstile）领取测试 QMS，或从其他测试钱包转入少量 QMS。
3. 首页应显示余额（最多 6 位小数）；若余额变动但没有对应交易（出块奖励/提款），记录页会显示“区块奖励 / 提款（无交易）”。
4. 进入“转账”，输入收款地址与金额 → “检查交易”：应显示下一块 base fee、priority、max fee = 2×nextBase+priority、预计手续费、最高总成本、gas 估算与 20% 余量、新地址/大额等警告；确认后广播。
5. 在“记录”中观察该 hash 的状态从 Pending → Included → Finalized；展开详情可看 nonce、block、gasUsed、实付费用、浏览器链接。期间没有倒计时。
6. dApp：加载任意本地测试页（或使用 `test/e2e/mock-server.mjs` 的页面）确认 `eip6963:announceProvider` 可见；发起 `eth_requestAccounts` 后应弹出独立审批窗口，显示来源、方法、链、摘要、原始参数；批准后返回账户；`personal_sign`、`eth_sendTransaction` 同理；拒绝返回 4001。
7. 设置中可切换中英文、自动锁定时间；输入密码后可逐词查看助记词；输入可选 Etherscan V2 key 后可获取 Sepolia 历史。
8. 点击“锁定”后 popup 只显示解锁页；解锁后地址/记录保留。

### 5.3 自动化复跑

```powershell
npm run test
npm run e2e                  # 真实扩展 + 本地 mock EVM；不广播真实交易
npm run e2e:live            # QMS Testnet 真实广播；消耗 M0 探针账户少量测试 QMS
npm run e2e:live:sepolia    # Sepolia 真实广播；导入 .secrets/sepolia-test-wallet.json，等待 finalized（约 15 分钟）
```

`npm run e2e:live` 需要 `.secrets/m0-probe-wallet.json`（M0 探针私钥，已忽略）且余额 ≥0.05 QMS；每次运行创建新的临时钱包并转入 0.2 QMS。`npm run e2e:live:sepolia` 需要 `.secrets/sepolia-test-wallet.json` 且余额 ≥0.005 Sepolia ETH，每次运行发送 0.01 ETH。输出分别在 `docs/m1-live-qms-results.json`、`docs/m1-live-sepolia-results.json` 与 `docs/screenshots/`。

## 6. 已知限制（M1，按优先级）

1. **Sepolia 完整历史需要可选 Etherscan V2 API key**；无 key 只显示本地交易（余额始终走 RPC）；真实转账/最终性本身不需要 key，已通过。
2. **钱包内直发仅支持原生资产**；dApp 可发起合约调用（含 ERC-20 transfer/approve），UI 解码常见 selector；钱包内 ERC-20 列表/直发未纳入 M1。
3. **替换/取消交易**：数据模型与 nonce 合并已预留，但 M1 未提供 UI/流程（M2）。
4. **EIP-712** 仅通过 keyring 单元测试验证签名；Playwright 页面 E2E 未逐步点击 typed-data 审批（M2 可补）。
5. **二维码**：收款页使用本地图标占位，未实现真实二维码编码（不引入远程库/图片）。
6. **自动锁定** 依赖 chrome.alarms；Chrome 最短可靠周期约 30 秒，分钟级设置无问题；精确的秒级锁屏不在 M1。
7. **公开 RPC 限流/瞬时滞后**：dRPC 公共端点共享限流；无 debug/trace；M2 计划支持自定义 RPC 与 dRPC key。
8. **钓鱼检测** 为本地启发式，不构成完整反钓鱼数据库。
9. **代码签名/打包**：M1 未生成商店 zip、未做第三方审计；README 与隐私政策为 M1 基线，商店素材清单在 M2 完成。
10. M1 不包含 ERC-4337/Passkey/Paymaster/EIP-7702 钱包流程（M3）及 PQ 验签实现（M4，等 QMS 公布方案）。

## 7. 下一阶段（M2）建议顺序

1. 替换/取消（同 nonce 提价 10%+，重新估算/审批）。
2. 自定义 RPC、dRPC key、可选权限申请流程；隐私模式。
3. 补齐 EIP-712 页面 E2E、切链/账户事件 E2E。
4. 商店 zip、隐私政策定稿、商店素材清单、依赖/权限/secret 审计复跑。
5. 详细 M2 任务拆分见 [`M2-plan.md`](./M2-plan.md)（尚未开始实施）。
