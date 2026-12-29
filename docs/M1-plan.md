# QMS Wallet — M1 详细任务拆分与合约/接口设计草案

> 状态：M1 开工前基线（2026-12-28）。M0 实测结论见 [`qms-findings.md`](./qms-findings.md)。
> 本文是工程草案，不是对 QMS 未公开特性的承诺。任何 QMS 未来参数在官方公布并实测前不得写死。

## 1. M1 范围

### 1.1 必须交付

- Chrome MV3 扩展，`minimum_chrome_version: 111`；TypeScript strict；esbuild 构建；viem 链交互。
- 数据驱动链配置，默认内置 QMS Testnet（19480）与 Ethereum Sepolia（11155111）。
- BIP39 助记词创建/导入、强制备份确认、解锁/锁定、自动锁定、多账户派生与管理。
- 原生资产收款、余额、EIP-1559 转账、交易历史、交易详情、pending / included / finalized 状态。
- EIP-1193 provider + EIP-6963 发现；个人签名、EIP-712、`eth_sendTransaction` 的审批/拒绝流程。
- 钱包内直发仅支持链原生资产（QMS / Sepolia ETH）。dApp 发起的任意合约调用（含 ERC-20 `transfer` / `approve`）在 M1 支持并尽量解码常见 selector；钱包内 ERC-20 资产列表与直发列入 M2（如要求 M1 必须包含，请在 M0 汇报后确认）。
- 单元测试、Playwright 真实扩展 E2E、QMS Testnet 与 Sepolia 真实验收脚本/自测步骤。

### 1.2 明确不做（M1）

- 不构造或广播 type 3 blob 交易。
- 不把裸私钥导入作为主路径；M1 不提供裸私钥导入 UI（只接受助记词种子账户）。
- 不做跨链桥、Swap、NFT、硬件钱包、法币估值。
- 不实现智能账户、Passkey 登录、Paymaster、EIP-7702 升级（M3）。
- 不实现任何 PQ 签名算法、PQ 预编译调用或 PQ 交易格式（M4，等 QMS 官方方案）。
- 不申请 `tabs`、`webRequest`、`<all_urls>` host 权限。dApp provider 需要向所有 http/https 页面注入 content script；这会在商店展示“读取和更改所有网站数据”的站点访问提示，属于功能必需，需在隐私政策与商店说明中如实披露。

## 2. 目标工程结构

```text
qms-wallet/
  src/
    manifest.json                 # 模板/生成产物均由构建脚本校验权限
    background/
      index.ts                    # 消息入口、端口管理、alarm、锁定
      vault.ts                    # 加密 vault、密码退避
      keyring.ts                  # BIP39/BIP32、派生、签名（只在 SW 内存）
      chains.ts                   # 配置加载、adapter 选择、自定义 RPC（M2）
      adapters/
        types.ts                  # ChainAdapter 接口
        qms-testnet.ts            # QMS 特性唯一集中点
        standard-evm.ts           # Sepolia / 通用 EVM
      rpc-proxy.ts                # 只读 RPC 白名单代理
      tx-service.ts               # 费用、估算、模拟、nonce、广播、跟踪
      nonce-manager.ts            # 本地 pending + 链上 nonce 合并
      history.ts                  # Blockscout API + 本地记录合并
      approval-store.ts           # 待审批 dApp 请求（含窗口管理）
      phishing.ts                 # punycode / 混同字符 / 相似域名检测
      provider-router.ts          # EIP-1193 方法白名单与权限
    content/
      content.ts                  # 隔离世界 relay，origin 只由 sender 推导
      inject.ts                   # MAIN world：EIP-1193 provider + EIP-6963
    popup/
      index.html, main.ts(x)      # 创建/导入/解锁/账户/资产/收发/历史/设置
    approval/
      index.html, main.ts(x)      # dApp 连接/签名/交易审批页
    shared/
      chains.json                 # ethereum-lists/chains 原始格式 + 钱包扩展字段
      protocol.ts                 # 带判别联合的类型化消息 + 运行时校验
      types.ts
      errors.ts
      i18n/                       # zh-CN、en-US
      format.ts                   # 金额/地址/时间展示，无倒计时
  packages/
    sdk/                          # 纯 TS、无私钥逻辑：链定义、fee/gas/finality 纯函数
    contracts/                    # Foundry：M0 探测合约、M3/M4 接口骨架
  scripts/
    build.mjs                     # esbuild + 静态资源 + manifest 权限生成/校验
    m0-*.mjs                      # M0 探针（只读/显式广播开关）
  test/
    unit/                         # vitest
    e2e/                          # Playwright 加载 dist
  docs/
```

## 3. 数据驱动链配置

`src/shared/chains.json` 以 ethereum-lists/chains 的 JSON 结构为源，新增钱包字段放在 `qmsWallet` 命名空间：

```jsonc
{
  "name": "QMS Testnet",
  "chain": "QMS",
  "rpc": ["https://rpc.testnet.qms.finance"],
  "features": [{ "name": "EIP155" }, { "name": "EIP1559" }],
  "faucets": ["https://faucet.testnet.qms.finance"],
  "nativeCurrency": { "name": "QMS", "symbol": "QMS", "decimals": 18 },
  "infoURL": "https://qms.finance",
  "shortName": "qmstest",
  "chainId": 19480,
  "networkId": 19480,
  "slip44": 1,
  "explorers": [{ "name": "QMSScan", "url": "https://testnet.qmsscan.io", "standard": "EIP3091" }],
  "status": "active",
  "qmsWallet": {
    "profile": "qms-testnet",
    "explorerApi": "https://testnet.qmsscan.io/api",
    "finality": "explicit",
    "txTypes": ["0", "1", "2", "4"],
    "largeTransferThreshold": "1000000000000000000",
    "defaultRpc": "https://rpc.testnet.qms.finance"
  }
}
```

- `profile` 只允许 `qms-testnet` 或 `standard-evm`；adapter 工厂据此选择实现。新增普通 EVM 链只新增 JSON，不改代码。
- QMS 网络名称、RPC、浏览器、水龙头均来自配置；**链 ID 19480 与 `qmstest` 只是当前 Testnet 数据**，主网配置不得在代码中出现。
- 自定义 RPC 属于 M2：添加时在 popup 用户手势内调用 `chrome.permissions.request` 申请可选 host 权限；拒绝则只保存不启用。默认 manifest host 权限从内置配置的 RPC 与 Blockscout API 域名生成，不使用通配符。
- 默认 manifest `permissions`：`storage`、`alarms`、`clipboardWrite`（如用 `navigator.clipboard` 可去掉）。`host_permissions` 仅内置 RPC/explorer API 域名。`content_scripts.matches` 为 `http://*/*` 与 `https://*/*`（+ `file://` 不启用）。

## 4. 核心 TS 接口

```ts
export type ChainProfile = 'qms-testnet' | 'standard-evm';
export type TxLifecycle = 'pending' | 'included' | 'finalized' | 'reverted' | 'dropped' | 'replaced' | 'cancelled';

export interface FeeQuote {
  chainId: number;
  blockNumber: bigint;
  baseFeePerGas: bigint;        // latest block
  nextBaseFeePerGas: bigint;    // EIP-1559 helper from parent block
  maxPriorityFeePerGas: bigint; // user-adjustable
  maxFeePerGas: bigint;         // user-adjustable, default from adapter
  gasLimit: bigint;             // ceil(estimate * (1 + bufferBps/10000))
  estimatedGas: bigint;
  maxTotalCostWei: bigint;      // gasLimit * maxFeePerGas + value
  policy: 'qms-2x-next-base-plus-priority' | 'evm-1559';
}

export interface ChainAdapter {
  readonly profile: ChainProfile;
  readonly supportsType3: boolean;           // false for QMS
  readonly finalityTag: 'finalized';         // always use explicit finalized tag
  computeNextBaseFee(parent: BlockLike): bigint;
  computeDefaultFees(ctx: FeeContext): Promise<Pick<FeeQuote, 'baseFeePerGas' | 'nextBaseFeePerGas' | 'maxPriorityFeePerGas' | 'maxFeePerGas'>>;
  gasBufferBps: number;                      // QMS: 2000
  assertSupportedTxType(type: 0 | 1 | 2 | 4): void;
  getFeeWarning(adjusted: { maxFeePerGas: bigint; maxPriorityFeePerGas: bigint }, ctx: FeeContext): string | null;
  mapExplorerTx(item: ExplorerTx, finalizedBlock: bigint): TxRecord;
  historyProvider: 'blockscout-v2';
}
```

### 4.1 QMS adapter 公式（必须有表驱动单测）

- `nextBaseFee = parent.baseFee * (1 ± (gasUsed - target) / target / 8)`，`target = gasLimit / 2`，整数向下取整，base fee 不得低于 0；QMS 与标准 EIP-1559 客户端在同一公式下验证一致（M0 轨迹检查 48 个区块全部匹配）。
- `priority = eth_maxPriorityFeePerGas`（不可用或为 0 时回退到 `eth_feeHistory` 的 50 分位，再回退到配置下限）。
- `maxFeePerGas = 2 * nextBaseFee + priority`（QMS 默认策略；用户可改）。
- `eth_gasPrice` 不用于 `maxFeePerGas`。它只用于校验/展示：QMS 上 `gasPrice == priority + 2 * latestBaseFee`；当 base fee 远小于 1 gwei 时，这个数与默认 `maxFee` 很接近，容易掩盖差异，测试必须用大 base fee 的 mock 覆盖。
- `gasLimit = ceil(eth_estimateGas(tx) * 120 / 100)`，所有交易类型/合约调用都加 20%。用户可手动调高；低于估算值需显著警告且默认不允许。
- `eth_estimateGas` 失败/回退：阻断发送，展示 decoded revert 原因与原始错误；不得用固定 gas 伪装成功。允许的例外只有 RPC 不支持估算且用户显式选择“高级：自定义 gas”（M2 再评估，M1 默认不做）。
- 费用展示：`最高费用 = gasLimit * maxFeePerGas`；另展示 `预计费用 = gasLimit * (nextBaseFee + priority)`，并说明 base fee 销毁、priority 给矿工。
- 自动设置 `type: 'eip1559'`（2）；dApp 显式请求 type 0/1 时可按原类型构造，但必须在审批页显示且不生成 type 3。

## 5. Vault / Keyring 安全设计

### 5.1 存储格式

```ts
interface VaultV1 {
  version: 1;
  kdf: { name: 'pbkdf2-sha256'; iterations: 600_000; salt: string /* 32 random bytes, base64 */ };
  cipher: { name: 'aes-256-gcm'; iv: string /* 12 random bytes */; ciphertext: string /* includes 16-byte tag */ };
  aad: { version: 1; vaultId: string }; // 作为 GCM additionalData
  publicMeta: { accounts: Array<{ index: number; address: `0x${string}`; name: string }>; selectedIndex: number };
}
```

- 明文 payload 为 `{ mnemonic, passphrase?: '' }`（M1 不启用额外 passphrase，保留字段版本位）。
- WebCrypto：`PBKDF2`（SHA-256, 600k, 32-byte key）→ `AES-GCM 256`；每次创建/改密重新生成 salt 与 iv；不重用。
- 先 `crypto.getRandomValues` 生成 16 字节熵并转 BIP39 12 词（128 bit）或 24 词（256 bit，可选）；导入使用 `@scure/bip39` 校验 checksum。
- 派生：`m/44'/60'/0'/0/{index}`，默认 index 0；地址用小写存储，展示 EIP-55 checksum。
- 私钥仅在解锁期间通过 `@scure/bip32`/`viem` 按需派生；签名后不缓存私钥。锁定时清空 seed/私钥/派生缓存并丢弃待签名 payload；popup 永远拿不到助记词/私钥。
- 解锁失败退避：内存计数 + `chrome.storage.local` 持久化 `failedAttempts` / `lockedUntil`；第 5 次起延迟 5s，指数增长上限 5 分钟；成功解锁清零；错误提示不区分“密码错误”和“vault 损坏”。
- 自动锁定：默认 15 分钟，可选 1/5/15/30/60；`chrome.alarms` 作为 SW 休眠后的兜底，内存 `setTimeout` 做精确检查；任何需要解锁的操作刷新活动时间。SW 被回收后内存丢失，下一次请求视为锁定。
- 备份：创建后进入强制备份流程（显示一次助记词、随机抽 3 个位置确认、完成后才允许进入首页）；不提供跳过；不自动复制/上传/日志。设置中可再次查看，但必须重新输入密码并弹出明确警告；查看后自动开启防截屏提示（文案）并在 60 秒后自动收起（M1 可实现基本收起）。
- 剪贴板：只复制公开地址；不复制助记词/私钥。
- 日志：统一 `redact()`，禁止打印 mnemonic/privateKey/signature/password；不接入远程日志或分析。

### 5.2 明文助记词处理边界

- 助记词只在 `vault.create/import/revealBackup` 的 background 内存短暂存在；recover 流程确认后立即丢弃。
- `revealBackup` 属于高敏消息，仅接受来自 popup 扩展页（校验 `sender.url` 前缀）且处于解锁状态；返回后不缓存。content script 无任何可达该消息的路径。
- 单测必须断言：发送给 popup/content 的 `vault.status`、`accounts.list`、`tx.prepare`、`provider.response` 中不包含 mnemonic/privateKey 字段；日志 spy 不出现测试助记词。

## 6. 交易流水线与 Nonce 管理

```ts
type TxRecord = {
  id: string; chainId: number; from: Address; to: Address | null; value: string; data: Hex;
  nonce: number; type: 0 | 1 | 2 | 4; gasLimit: string; maxFeePerGas: string; maxPriorityFeePerGas: string;
  hash?: Hex; blockNumber?: string; blockHash?: Hex;
  status: 'pending' | 'included' | 'finalized' | 'reverted' | 'dropped' | 'replaced' | 'cancelled';
  source: 'wallet' | 'dapp' | 'history'; origin?: string; createdAt: string; updatedAt: string;
  replaces?: string; replacedBy?: string; explorerUrl?: string;
};
```

流程：`draft → simulate(estimateGas) → feeQuote → awaiting_approval → signed → broadcast → pending → included → finalized`；revert 的 included 交易最终为 `reverted`（费用已花，不叫成功）。

- Nonce：`nextNonce = max(eth_getTransactionCount(from,'latest'), eth_getTransactionCount(from,'pending'), max(local active pending nonce) + 1 if any)`。本地 active = `pending` 且未被替换/取消。广播返回 “nonce too low” 时重读链上并重新提示，不能静默重签另一个 nonce。
- 余额预检：`balance >= value + gasLimit * maxFeePerGas`；不足则阻止发送并显示差额（还需考虑同账户其他待确认交易的占用；M1 至少按 active pending 预留）。
- 发送前 `eth_estimateGas` 使用真实的 from/to/value/data，不带 `gas`；估算结果可被 RPC 缓存，不做安全假设。
- 广播后持久化 `TxRecord` 与 raw tx（raw tx 不含私钥，可存）；轮询 `eth_getTransactionReceipt`；每 2s（前 30s）后 5s，SW alarm 兜底；被挖出即 `included`，仅当 `receipt.blockNumber <= finalizedBlock` 才 `finalized`，不发“还剩几秒”的倒计时。
- 重组/丢失：`included` 后若 `blockHash` 不在规范链或 `finalized` 前交易消失，回退 `pending` 并继续查询；连续 N 个区块（建议 12）未找到且 nonce 已被其他交易占用 → 标记 `dropped` / `replaced`。不把 included 当最终成功。
- 替换/取消（M2）：同 nonce，`maxFee >= old.maxFee * 1.1` 且 `priority >= old.priority * 1.1`，再次估算 gas 并走完整审批；取消 = 同 nonce 向自己转 0 值。M1 数据模型和 nonce 合并先预留 `replaces/replacedBy`。
- 历史与余额：余额以 `eth_getBalance` 为准；历史来自 Blockscout v2 `/addresses/{address}/transactions` + `/addresses/{address}/withdrawals`；合并本地 pending/included 记录与提款/奖励记录。Blockscout 返回 200 空 body、429、5xx 时降级：仍显示本地记录并提示“历史暂时不可用”，不推断余额。
- 提款/奖励：无交易余额增加显示为“区块奖励/提款（无交易）”，有独立记录；不要求 `from`；不计入 nonce。
- pending 历史 item 与链上 tx 通过 hash 去重；`finality` 字段只作辅助，最终状态用 `eth_getBlockByNumber('finalized')` 判定。

## 7. dApp Provider（EIP-1193 / EIP-6963）

### 7.1 注入与来源

- `inject.ts` 在 MAIN world、`document_start` 运行，定义不可枚举/只读的 `window.qmsWallet`（可选）并构造 provider；实现 `request`、`on/removeListener`、`isQmsWallet: true`、`chainId`、`selectedAddress`（仅已授权站点返回）。
- 注入后立即按 EIP-6963 派发 `eip6963:announceProvider`：`info = { uuid, name: 'QMS Wallet', icon: data:image/svg+xml;base64,..., rdns: 'io.qms.wallet' }`；同时监听 `eip6963:requestProvider` 重新广播。
- 页面 ↔ MAIN world 用带随机 channel 标识的 `postMessage`；content relay 校验 `event.source === window` 与消息形状，重新包装后经 `chrome.runtime.connect` 发 background。**origin 不从消息体读取**，由 `port.sender.origin` 推导；port.sender 缺失/非 http(s) 直接拒绝。
- provider 只暴露白名单方法；未知方法返回 4200；内部 `ui.*`/`vault.*` 消息永远不转发给页面。`eth_sign`、`eth_signTransaction`、`wallet_addEthereumChain` 的未授权变体等默认不支持。

### 7.2 方法白名单

- 只读（不弹审批，仅已配置链）：`eth_chainId`、`net_version`、`eth_blockNumber`、`eth_call`、`eth_estimateGas`、`eth_getBalance`、`eth_getCode`、`eth_getStorageAt`、`eth_getTransactionCount`、`eth_getTransactionByHash`、`eth_getTransactionReceipt`、`eth_getBlockByNumber`、`eth_getBlockByHash`、`eth_getLogs`、`eth_gasPrice`、`eth_maxPriorityFeePerGas`、`eth_feeHistory`、`eth_getProof`。
- 需要授权/审批：`eth_accounts`（仅返回已授权账户，空数组触发 4100 语义）、`eth_requestAccounts`（弹连接审批）、`eth_sendTransaction`、`personal_sign`、`eth_signTypedData_v4`、`wallet_switchEthereumChain`。
- 可选 M2：`wallet_addEthereumChain`（仅允许新增/切换到与内置配置一致的链，需审批）、`wallet_revokePermissions`。
- 所有参数按方法做运行时校验和长度/链 ID 限制；返回规范错误（4001 用户拒绝、4100 未授权、4200 不支持、4900 未连接、4901 链未连接、-32601 方法不存在、-32602 参数错误、-32603 内部错误）。
- `eth_sendTransaction` 必须经过与钱包内转账相同的 `estimateGas → +20% → feeQuote → 模拟` 流程；dApp 传入的 gas 字段不直接信任，展示“dApp 建议 gas/费用”与钱包计算值，默认用钱包值；dApp 给的 `maxFee` 过小时展示警告并允许用户采用钱包建议。
- 审批页显示：来源站点（punycode + Unicode 解码）、完整 origin、链名称/ID、方法、人类可读摘要、原始参数 JSON、预计费用/最高费用、模拟结果/失败原因、钓鱼警告。
- 待审批请求在 background `ApprovalStore` 中保存 `{id, origin, tabId, portKey, chainId, method, params, summary, warnings, fee, createdAt}`；审批窗口为 `chrome.windows.create` 的独立 popup 页；用户关闭窗口或拒绝 → 返回 4001；连接审批只对当前 origin 生效；切换链后未授权站点仍不可读账户。

### 7.3 钓鱼/域名相似度检测（M1 必做）

- 输入：`port.sender.origin`；输出：`{ level: 'ok' | 'warn' | 'block', reasons: string[] }`。
- 规则：IDN punycode（`xn--`）→ 显示解码后的 Unicode，并与 punycode 并列；解码 label 混合脚本（Latin+Cyrillic/Greek 等）→ high warn；已知混同字符映射（如 Cyrillic а/е/о/р/с/у/х、Greek ο/ν/ρ 等）得到 skeleton；若 skeleton 等于受保护域名（`qms.finance` 及其子域、`testnet.qmsscan.io`、常见钱包/交易所品牌域）而真实 hostname 不同 → block 级别警告（默认不允许一键确认，需额外勾选）；高风险 TLD/短域名/过多连字符作为 warn；IP 地址、非 https（localhost 除外）→ warn。
- 不声称完整 PhishTank 级防护；本地规则确定性可测，无网络请求。已知域列表放配置并版本化。

## 8. UI 页面与状态

1. 欢迎页：创建新钱包 / 导入助记词 / 语言切换。
2. 创建：设置密码 → 显示助记词（一次性，禁止复制按钮） → 抽词确认 → 完成。
3. 导入：输入助记词（自动小写/去多余空格，校验 checksum）→ 设置密码 → 完成。
4. 锁定页：输入密码解锁；退避提示。
5. 主界面：账户切换/新增/重命名；链切换（QMS Testnet / Sepolia）；资产余额；收款（地址+二维码可选，本地生成）；发送；历史；设置。
6. 发送：收款地址校验（EIP-55/全小写/ENS 不做）→ 金额（18 位精度）→ 费用（高级可调 priority/maxFee/gasLimit）→ 预检/模拟 → 新地址/大额警告 → 确认并输入密码（或保持解锁则直接确认；M1 设计为“解锁会话内确认”，高额/新地址多一步勾选）→ 结果页。
7. 交易详情：状态徽章 pending/included/finalized/reverted、hash、区块、nonce、费用明细、浏览器链接；pending 时只显示状态，不显示倒计时。
8. 审批页（独立窗口）：连接 / 签名 / 交易；来源、摘要、原始数据折叠、费用、警告、拒绝/批准。
9. 设置：自动锁定时间、语言、隐私模式（M2）、自定义 RPC/dRPC key（M2）、已连接站点（M1 可只读列表/撤销）、备份查看。

所有破坏性/高风险操作需明确二次确认；错误信息不泄露内部路径/堆栈。i18n key 类型化，zh-CN 与 en-US 均有完整文案，缺失 key 在测试中失败。

## 9. 工作包拆分（建议顺序，2 人周级别）

| 工作包 | 内容 | 依赖 | 预计 |
|---|---|---|---|
| WP0 | 工程脚手架：package、TS strict、esbuild 多入口、manifest 生成/校验、vitest、Playwright 基础 | M0 | 0.5 天 |
| WP1 | shared：链配置、protocol 类型/校验、错误、格式化、i18n 基础 | WP0 | 0.5 天 |
| WP2 | vault/keyring：加解密、BIP39/BIP32、账户、退避、锁定、单测 | WP1 | 1.5 天 |
| WP3 | chain adapter + SDK：fee/gas/finality/history 映射纯函数 + 单测 | WP1 | 1 天 |
| WP4 | background：消息路由、RPC 代理、余额/历史、nonce、tx-service、持久化 | WP2, WP3 | 1.5 天 |
| WP5 | content/inject/provider：EIP-1193、EIP-6963、白名单、审批存储、钓鱼检测 | WP1 | 1 天 |
| WP6 | popup UI：创建/导入/解锁/主页/收款/发送/历史/详情/设置 | WP2–WP4 | 2 天 |
| WP7 | approval UI + dApp 流程端到端接线 | WP5, WP6 | 1 天 |
| WP8 | 单测补全 + Playwright E2E（mock/local + 真实测试网） | WP4–WP7 | 1.5 天 |
| WP9 | 安全自查、README、自测手册、已知限制、商店素材清单（M2 前置） | 全部 | 0.5 天 |

## 10. 测试矩阵

### 10.1 单元测试（vitest）

- vault：创建/解锁、错误密码、AAD/密文/IV 篡改、唯一 salt/iv、600k 迭代参数、退避时间、锁定清空、备份确认、日志脱敏。
- 派生：固定测试助记词（公开测试向量，仅测试用）的地址/路径向量；多账户索引；非法助记词/checksum。
- 费用：下一块 base fee（低于/等于/高于 target、整数边界、base fee 极小值）；QMS 大 base fee 下 `eth_gasPrice` 不等于推荐 `maxFee`；priority 回退；用户调整合法性；最高费用溢出防护（bigint）。
- gas：20% 向上取整（21000→25200；奇数估算）；估算失败阻断；用户调高；调低警告/拒绝。
- 序列化：EIP-1559 字段、chainId、nonce、data、type 2；显式拒绝 type 3；SDK 纯函数与 viem 结果对照。
- nonce：latest/pending/本地合并；同 nonce 替换/取消预留；nonce too low 错误。
- 历史：Blockscout 交易+withdrawals 合并、无交易余额变化、200 空 body/429/500 降级、去重、finalized 判定。
- 钓鱼：`xn--` 解码、混合脚本、混同字符 skeleton 命中/不命中、IP/http 警告、正常域名 ok。
- provider：方法白名单允许/拒绝、未知方法 4200、未授权 `eth_accounts` 空、批准后返回账户、拒绝 4001、切换链事件、内部消息不可达、content 不能伪造 origin。
- 协议校验：每个消息判别联合的合法/非法样例；popup 消息不含秘密字段。

### 10.2 Playwright E2E（真实扩展）

- 使用 `chromium.launchPersistentContext` 加载 `dist/`，读取 service worker；不使用 mock 扩展 API。
- 场景 A（本地/可重复）：启动本地 EVM RPC（anvil 或 Node 测试 RPC）→ 创建钱包 → 备份确认 → 收款页复制地址 → 从测试账户转入 → 发送 → 审批 → pending/included/finalized 徽章。
- 场景 B（真实网络）：QMS Testnet 创建/导入测试钱包 → 水龙头领测试 QMS（人工）→ 收款页 → 转账 → 等待 finalized；Sepolia 同流程。脚本默认只读/可跳过广播；广播需显式 `ALLOW_LIVE_BROADCAST=1` 与测试密钥环境变量，禁止在 CI 默认跑真实资产。
- 场景 C（dApp）：本地测试页面（`http://127.0.0.1`）加载 EIP-6963 发现 + `eth_requestAccounts` + `personal_sign` + `eth_sendTransaction`；拒绝/批准两条路径；页面校验 provider 不响应内部方法。
- 截图与 trace 仅在失败时保存；任何日志不得包含助记词/私钥。

### 10.3 真实网络验收（M1 完成标准）

- QMS Testnet：用扩展完成至少一笔真实 QMS 转账，状态到 finalized， explorer 链接可见；切到 Sepolia 完成一笔真实转账并 finalized。
- 若任一步被水龙头/网络/费率阻塞，报告具体错误与已完成的只读验证，不伪造完成。

## 11. 合约与接口设计草案（M3/M4 前置，M1 只落骨架）

> 原则：M1 不部署任何账户/Paymaster 合约；M3 部署前必须先实测 EntryPoint v0.8、bundler、Paymaster 在 QMS Testnet 的可用性；M4 不实现任何未经 QMS 公布的 PQ 算法/预编译/参数。

### 11.1 Solidity 接口

```solidity
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice ERC-4337 validation result: 0 = valid, 1 = invalid signature, otherwise packed time range.
/// @dev Must be called only from the account during validation; verifier is stateless/view.
interface ISignatureVerifier {
    function validate(bytes32 userOpHash, bytes calldata signature) external view returns (uint256 validationData);
}

interface IECDSAVerifier is ISignatureVerifier {
    /// @dev owner is the secp256k1 address bound to this verifier configuration.
    function owner() external view returns (address);
}

interface IPasskeyVerifier is ISignatureVerifier {
    /// @dev WebAuthn credential public key (P-256) and optional metadata, registered by the account.
    function credentialId() external view returns (bytes32);
}

/// @notice Placeholder only. No algorithm, key size, signature layout, or gas constant is defined here.
/// @dev Must revert until QMS publishes the account-level PQ scheme; never deploy a fake verifier.
interface IPQVerifier {
    function schemeId() external view returns (bytes32);
    function verify(bytes32 digest, bytes calldata publicKey, bytes calldata signature) external view returns (bool);
}

interface IQmsAccount {
    function execute(bytes32 mode, bytes calldata executionCalldata) external payable;
    function isValidSignature(bytes32 hash, bytes calldata signature) external view returns (bytes4 magicValue);
}
```

- `ECDSAVerifier`：只做 ECDSA recover + 低 s 规范化检查（或依赖成熟库），失败返回 `1`；不处理重放/链绑定，由账户把 `userOpHash` 与 `chainId`/`entryPoint` 绑定。
- `PasskeyVerifier`：M3 实现 WebAuthn assertion 校验（`authenticatorData`、`clientDataJSON`、challenge 绑定、UV/UP 标志、credentialId 匹配、P-256 验签）。M0 已实测 QMS 上 `0x100` 的 P-256 预编译存在且验证有效签名返回 1；可用预编译 + 兼容性回退策略（若是通过 4337 bundler 的验证阶段 gas 规则限制，再评估 Solidity 回退库），并在 M3 实测 gas 后定稿。`0x100` 为 EIP-7951 地址，非 QMS 自创。
- `QmsAccount`（M3）：ERC-4337 v0.8 账户实现，初始化时绑定 `verifier`、owner/credential、EntryPoint、guardian（可选）；`validateUserOp` 只允许 EntryPoint 调用，按 `verifier.validate(userOpHash, signature)` 返回；执行阶段做访问控制；支持 ERC-1271；可升级（UUPS 或等价）并保留存储布局；EIP-7702 路径通过 canonical delegation designator 指向实现/代理，再调用 `initialize`，必须防初始化劫持。
- `QmsAccountFactory`（M3）：CREATE2 部署，盐由 `owner/credentialId + salt` 派生；地址反事实计算；`getAddress` 与 `createAccount` 一致；重复调用幂等。
- `QmsPaymaster`（M3）：EntryPoint 存入/取回；赞助策略（allowlist、每账户/时间窗限额、目标合约/selector 白名单、gas 上限）；`validatePaymasterUserOp` 严格按 EntryPoint v0.8 接口与验证阶段存储规则；Owner 权限两段式转移；紧急暂停；不托管用户资金。测试网先由运营 EOA 充值，脚本可重复执行（幂等检查）。
- `PQVerifierRegistry`（M4）：`bytes32 schemeId -> IPQVerifier`，由治理/管理员在 QMS 公布后注册；默认无已注册实现；账户在 scheme 未启用时拒绝 PQ 路径。M4 还要把大签名 calldata 与验签 gas 纳入 UserOp 费用估算与 Paymaster 限额。

### 11.2 目录与部署（M3 起）

```text
packages/contracts/
  foundry.toml                    # evm_version = "prague"（Osaka 兼容；部署前实测）
  src/
    interfaces/ISignatureVerifier.sol
    interfaces/IPQVerifier.sol
    interfaces/IQmsAccount.sol
    verifiers/ECDSAVerifier.sol
    verifiers/PasskeyVerifier.sol
    verifiers/PQVerifierStub.sol  # 永远 revert；仅占位测试
    account/QmsAccount.sol
    account/QmsAccountFactory.sol
    paymaster/QmsPaymaster.sol
  script/DeployM3.s.sol
  test/
```

- 部署脚本读取 `QMS_RPC_URL`、`DEPLOYER_PRIVATE_KEY`、`ENTRYPOINT_ADDRESS`（部署前实测确认）等环境变量；不把任何 key/地址硬编码进脚本；按 `chainId` 输出部署清单；同一脚本重复执行检查已有代码/配置。
- Foundry 当前在本机缺失（`forge/cast/anvil` 未安装）；M0 的只读探针用 Node+viem 完成。M3 前安装 Foundry 或用等价工具链；安装前不改用未验证的替代品。

## 12. 开放问题（M0 后需确认/官方公布）

1. QMS 账户级 PQ 签名算法、公钥/签名编码、是否/何时有验签预编译、是否采用 ERC-4337 v0.8 及哪个 EntryPoint 地址：官方文档（截至 2026-12-28）只说“评估中/预计 2027 Q1”，未公布参数；M4 前不得实现具体算法或地址。
2. QMS Testnet 上 EntryPoint v0.8、bundler、Paymaster 的可用地址与服务：待 M3 实测/确认。
3. QMS 主网链 ID、RPC、浏览器、水龙头：未公布，不写入配置模板的硬编码。
4. Sepolia 的 Blockscout 实例可用性/限流与是否有更合适的索引 API，待 M1 实测。
5. 钱包内 ERC-20 资产列表/直发是否必须进入 M1（当前草案列为 M2，dApp 合约调用 M1 已覆盖）。

## 13. 官方来源（M0 查阅，2026-12-28）

- Network and RPC: https://docs.qms.finance/for-developers/network-and-rpc/
- EVM Compatibility: https://docs.qms.finance/for-developers/evm-compatibility/
- Tools and wallets: https://docs.qms.finance/for-developers/tools-and-wallets/
- Explore a block: https://docs.qms.finance/onboarding/explore-a-block/
- Why QMS: https://docs.qms.finance/overview/why-qms/
- Releases: https://docs.qms.finance/overview/releases/
- The Race for Post-Quantum Blockchain Security (2026-12-15): https://qms.finance/news/qms-leading-the-race-for-post-quantum-security
- QMS Testnet 2, Post-Quantum Security, the Road to Mainnet (2026-12-10): https://qms.finance/news/testnet-2-post-quantum-security-and-the-road-to-mainnet
- ethereum-lists/chains eip155-19480.json: https://github.com/ethereum-lists/chains/blob/master/_data/chains/eip155-19480.json
- EIP-7951 (P-256 precompile): https://eips.ethereum.org/EIPS/eip-7951
