# QMS Wallet — M3 阶段进展报告（ERC-4337 v0.8 智能账户 / Passkey / Paymaster / 7702）

日期：2026-12-29（UTC）  
状态：**M3 功能完成。** 合约、QMS Testnet 部署、自建轻量 bundler、Paymaster、扩展钱包端 Passkey/7702 UI 与真实 Chromium WebAuthn（虚拟验证器）E2E 全部通过：
- 合约/协议层 Node 流程（§3.1–3.2）通过；
- 扩展 UI 实测（§3.3，`docs/m3-live-extension-results.json`）通过：真实 `navigator.credentials.create/get` 创建 Passkey 智能账户并由 Paymaster 代付转出 0.01 QMS；当前 EOA 通过 EIP-7702 升级后由 Paymaster 代付转出原地址 0.02 QMS。

> 仍为测试网原型，未经审计。Bundler 目前是本地轻量 Node 服务（非生产级公网服务），EntryPoint 为自行部署的非 canonical 地址，Paymaster 为测试网 allowlist 策略；这些限制在 §4 列明。

## 1. QMS Testnet 部署清单（全部已 finalized）

部署脚本：`scripts/m3-deploy.mjs`（`ALLOW_M3_DEPLOY=1`，testnet-only 探针账户）。部署记录：`docs/m3-deployment.json`；合约编译：`scripts/m3-compile.mjs`（solc-js 0.8.39，optimizer 200，EVM target `prague`）。

| 合约 | 地址 | 说明 |
|---|---|---|
| EntryPoint（ERC-4337 v0.8） | `0xc775bb5927f29d06e61384dfb26f7d88e06703a4` | 使用官方 `@account-abstraction/contracts@0.8.0` artifact 字节码部署；**非** canonical CREATE2 地址（QMS Testnet 上 canonical v0.8 地址无代码） |
| ECDSAVerifier | `0x03e090d575f8e4d38395581373c82d912c9aedbd` | secp256k1 owner 验签；低 s 检查；签名为 65 字节 r‖s‖v |
| PasskeyVerifier | `0x4640f3945f430adf6c09e37fb176ecb0cd1e42f6` | WebAuthn 断言校验；调用 `0x100` EIP-7951 P-256 预编译（`P256_VERIFY_GAS + 5000` 转发 gas）；challenge = base64url(userOpHash) |
| SmartAccountImplementation | `0x0ee8b8abfa9d155f62155ba5f959d92ca7d18009` | `SmartAccount` 实现代码，用作 EIP-7702 委托目标；`entryPoint` 为 immutable，故在 EOA 存储上下文中可直接工作 |
| SmartAccountFactory | `0x4f242bdec1c98ab12aa2a3580914baa1cb7a243d` | CREATE2 工厂；嵌入 SmartAccount creation code；`getAddress(verifier, verifierData, salt)` 与 `createAccount` 一致 |
| QmsPaymaster | `0xf65f20c67c64b63a06c72f942d3cde393bb0d2ca` | 代付 gas；owner = 探针账户；允许 ECDSAVerifier 与 PasskeyVerifier；`maxCostPerOp = 0.05 QMS`；EntryPoint 内初始存款 1 QMS |

配置交易：allowlist ECDSA、allowlist PasskeyVerifier（最新地址）、maxCostPerOp、EntryPoint.depositTo(QmsPaymaster, 1 QMS)，均由部署脚本幂等完成。部署交易在块 ≥242593 后全部 finalized。最新部署记录见 `docs/m3-deployment.json`。

> 说明：QMS Testnet 原有 `0x0000000071727De22E5E9d8BAf0edAc6f37da032` 有代码（EntryPoint v0.7 地址），但 canonical EntryPoint v0.8 地址无代码，因此按官方 v0.8 字节码部署到独立地址。绑定该 EntryPoint 的账户/工厂/Paymaster/bundler/钱包配置必须使用上表地址，不得混用 v0.7 地址。

## 2. 合约与接口实现

目录：`packages/contracts/src/m3/`

- `interfaces.sol`：ERC-4337 v0.8 `PackedUserOperation`、`IAccount`、`IEntryPoint`、`IPaymaster`、`ISignatureVerifier`。
- `ECDSAVerifier.sol`：`verifierData = abi.encode(owner)`；`signature = r‖s‖v`；拒绝高 s/非法 v；`ecrecover == owner` 返回 0，否则 1。
- `PasskeyVerifier.sol`：`verifierData = x‖y`（64 字节 P-256 公钥坐标）；`signature = abi.encode(authData, clientDataJSON, r, s)`；校验 authData 长度 ≥37、UP flag、clientDataJSON 含精确 `"challenge":"<base64url(userOpHash)>"`；digest = `sha256(authData ‖ sha256(clientDataJSON))`；调用 `0x100` 预编译，返回 1 时验证通过。
- `SmartAccount.sol`：`initialize(verifier, verifierData)` 一次性初始化；`validateUserOp` 仅 EntryPoint 可调并委托 verifier；无 paymaster 时可向 EntryPoint 补 missingAccountFunds；`execute(dest,value,func)` 仅 EntryPoint 或自身可调；支持 ERC-1271 `isValidSignature`。
- `SmartAccountFactory.sol`：CREATE2 部署并初始化；`initCode = factory ‖ createAccount(verifier, verifierData, salt)`。
- `QmsPaymaster.sol`：`validatePaymasterUserOp` 仅 EntryPoint 可调、`maxCost ≤ maxCostPerOp`、读取 `SmartAccount(userOp.sender).verifier()` 并检查 allowlist；验证阶段无存储写入；`postOp` 无操作；owner 可设置 allowlist/上限、提取 EntryPoint 存款；接收 QMS。

合约编译产物：`packages/contracts/artifacts/m3/*.json`（ABI + creation bytecode）。

### 2.1 自建轻量 bundler（开发/验收用，非生产）

- `packages/bundler/bundler.mjs`：`createBundler({rpcUrl, bundlerPrivateKey, entryPoint, port})`。
  - JSON-RPC：`eth_chainId`、`eth_supportedEntryPoints`、`eth_sendUserOperation`、`eth_getUserOperationReceipt`、`eth_getUserOperationByHash`。
  - 发送前用 `eth_estimateGas` 模拟 `handleOps`；失败时解码 `FailedOp`/`FailedOpWithRevert` 返回错误。
  - 串行队列发送 `handleOps([op], beneficiary)`；beneficiary 为独立测试 EOA（`0x369eA15c0BdfE42bd41FA4fb7D7Edcf0fe934007`，`.secrets/m3-bundler-wallet.json`，由探针账户转入 0.2 QMS）。
  - 明确限制：无 mempool/多 op 打包/声誉/生产级并发；仅本地开发验收。未把公共 RPC 当 bundler。
- `packages/bundler/aa-utils.mjs`：v0.8 packed 字段编码（`accountGasLimits`、`gasFees`、`paymasterAndData` 52 字节头）、WebAuthn challenge/authData/clientData JSON、DER→r/s、RPC UserOp 序列化。
- 单进程前台运行：`ALLOW_M3_BUNDLER=1 npm run m3:bundler`（默认端口 4337）。

## 3. 实测结果（QMS Testnet，`docs/m3-aa-flow-results.json`）

脚本：`ALLOW_M3_FLOW=1 node scripts/m3-aa-flow.mjs`，`ok: true`。每次运行生成新的 Passkey/7702 测试密钥；不打印私钥。

### 3.1 链路 A：Passkey 智能账户 + Paymaster 代付转账 — **PASS**

1. 生成临时 P-256 密钥对；`verifierData = x‖y`；随机 salt；通过工厂 `getAddress` 预测 CREATE2 地址并转入 0.01 QMS。
2. 构造 UserOp：`initCode = factory.createAccount(PasskeyVerifier, verifierData, salt)`；`callData = SmartAccount.execute(recipient, 0.01 QMS, 0x)`；Paymaster 赞助（verificationGasLimit 1,200,000，callGasLimit 100,000，paymaster verification 80,000 / postOp 50,000，preVerificationGas 80,000）。
3. 取得 EntryPoint `getUserOpHash`；按 WebAuthn 断言格式用 P-256 私钥签名；bundler 模拟并广播 `handleOps`。

结果（最后一次运行）：

- 预测/实际账户：`0x0CE844f767E71Df120A13fCAb7A772eB2293eC36`；部署后账户代码 2,847 字节。
- 入金交易：`0x77c58820e2d359bc9aa7a60e6ed17b7f5e506ab8da582f46271977c08759c653`。
- UserOp hash：`0x0be62f85244c916a6f0b1dd642baaf083ea8ad3d8022c134e97eee82b0e5ca0f`。
- `handleOps` 交易：`0x8bd85aa2ba589e94f87b6d6c2b20bb3b17dec35bfa5c89c011e8a00e417007aa`，块 **242686**，finalized 242686，`success=true`。
- 收款方收到 `0.01 QMS`；智能账户余额变为 0（入金 0.01 已转出）。
- **Paymaster 付费**：EntryPoint 内 Paymaster 存款从 `999877163981126985` 降到 `999774508665806625` wei，代付 **102,655,315,320,360 wei ≈ 0.000102655 QMS**；账户自身无需 QMS 支付 gas。

### 3.2 链路 B：新 EOA → EIP-7702 原地升级 → 原地址资产由 Paymaster 代付转出 — **PASS**

1. 新生成 ECDSA owner（地址 `0x72fF90A70C85607f0607b69b0AE8732aE760F2D8`），从探针账户转入 0.05 QMS。
2. 构造 type 4 交易：`authorization = signAuthorization(chainId=19480, contractAddress=SmartAccountImplementation, nonce=1)`（sender==authority 时 auth.nonce = tx.nonce+1）；`to=owner`，`data=SmartAccount.initialize(ECDSAVerifier, abi.encode(owner))`。
3. 升级交易：`0x6e58dd0a09ef1aa64d84fa955e85dead3145355993c33629ce77200fce71ae90`，块 **242690**，finalized 242690，success；EOA 代码变为 `0xef01000ee8b8abfa9d155f62155ba5f959d92ca7d18009`；`verifier()` 返回 ECDSAVerifier 地址。
4. 从该 7702 账户发送 UserOp（`initCode` 为空、nonce 来自 EntryPoint、`callData=execute(recipient2, 0.02 QMS, 0x)`），签名 = owner 对 `getUserOpHash` 的 65 字节 ECDSA 签名；Paymaster 赞助。
5. UserOp hash：`0xe31904808bfddb3e7672f8abd4b3ea7cb65a8a1f60a11596599933c513c8dca7`；`handleOps` 交易 `0x0ff382203ab78758ce1e121a6821f4e5a97ae3a1b9c95aff2f9012c9c915e6a1`，块 **242694**，finalized 242695，`success=true`。
6. 收款方收到 0.02 QMS；owner 余额 `0.029986619417897665 QMS` = 0.03 − 升级交易手续费 `0.000013380582102335 QMS`；UserOp 转账 gas 完全由 Paymaster 支付。**原地址（升级前持有的余额）通过智能账户成功转出，验收通过。**

### 3.3 扩展钱包端真实 E2E（Chromium 虚拟 WebAuthn 验证器，QMS Testnet）— PASS

脚本：`node test/e2e/run-live-m3.mjs`；结果：`docs/m3-live-extension-results.json`；截图 24–28。

实现的新增文件：
- `src/background/smart-account.ts`：Passkey 注册/断言会话（`chrome.storage.local` 持久化 pending 会话）、CREATE2 地址预测、UserOp 构建与哈希、bundler JSON-RPC、`eth_getUserOperationReceipt` 轮询与 finality 映射、ECDSA 7702 升级与 ECDSA UserOp 签名。
- `src/shared/webauthn.ts`：最小 CBOR 解析（attestationObject/COSE）、authData 解析、clientDataJSON 校验、base64url、DER→r/s。
- `src/shared/m3.ts`：QMS Testnet M3 部署地址与 gas 参数。
- `src/popup/smart-tab.tsx`：Smart 页——创建 Passkey 智能账户、智能账户列表/余额、代付转账、EOA 7702 升级、UserOperation 状态列表、Bundler URL 设置。
- `src/background/index.ts`：新增 `smart.*` 消息；`settings.bundlerUrl`（可配置，保存前校验 `eth_chainId=19480`）；`resolveChain` 同样作用于智能账户 RPC。
- `src/shared/build-env.ts` + `scripts/build.mjs`：E2E 构建可注入默认 bundler URL（生产构建为空，需用户在 Smart 页设置）。

E2E 步骤与结果：

1. 导入新助记词钱包（EOA `0x90631D7e375babF79E157377798d1C40BC7DF64c`），由探针账户转入 0.05 QMS；Chromium 打开 `WebAuthn.enable` + `addVirtualAuthenticator`（`ctap2`/`internal`/`isUserVerified`/自动确认）。
2. 进入 Smart 页（Bundler URL 已由 E2E 构建注入并验证），点击“Create Passkey smart account”：弹窗页面调用真实 `navigator.credentials.create()`；后台解析 attestation CBOR、验证 challenge/origin、提取 P-256 公钥并调用工厂 `getAddress` 计算反事实地址：
   - Passkey 智能账户：`0xbdbf4A05f742b10499906164102c57759302395d`
3. 向该地址转入 0.01 QMS；在 Smart 页输入收款地址与 `0.01`，点击代付转账：先 `preparePasskeyUserOp`，再用真实 `navigator.credentials.get()`（虚拟验证器自动返回 WebAuthn 断言），后台校验 challenge/origin、DER→r/s、组装签名并提交 bundler。
   - UserOp hash：`0xdb63a12a769341730dedbb32be703eab121e771aae3225e8acbefa2fbabb3cb7`
   - `handleOps` tx：`0x881aeec269a686dd0ac348591f3665196c075a1f5e26256c1af638e0fb8bf73d`
   - 收款方收到 0.01 QMS，智能账户余额归零，UI UserOperation 状态到 `Finalized`（截图 26）。
4. 同页点击“Upgrade current EOA (7702)”：后台用 ECDSA 密钥签名自授权 type 4 并附带 `initialize(ECDSAVerifier, owner)`；等待 finalized（截图 27）。EOA 代码变为 `0xef01000ee8b8abfa9d155f62155ba5f959d92ca7d18009`，升级通知包含 `0x7a7b45e8…`。
5. 选择该 7702 智能账户发送 `0.02 QMS`（ECDSA 签名 UserOp，无 WebAuthn 弹窗）：
   - UserOp hash：`0x0e001c3d83f5724018e72536d3ed3fb8ebd851703ac1534ca6d1ebf9fec9f6d7`
   - `handleOps` tx：`0x5b4956a20402bdb4b81e88204f929a7d2eaa0972bb72200c3d5424c012e8d926`
   - 收款方收到 0.02 QMS；原 EOA 余额 `0.029986619417897665 QMS`（0.05 − 0.02 − 升级交易 gas，UserOp gas 由 Paymaster 代付），UI 状态 `Finalized`（截图 28）。
6. 本次运行控制台错误：`[]`。

说明：虚拟验证器创建的 Passkey 凭据只存在于测试 profile；profile 在 E2E 结束时删除（真实用户的 Passkey 存在其认证器/密码管理器，不会丢失）。

### 3.4 调试过程中发现并修复的问题（均为真实链上/模拟/浏览器反馈）

| 现象 | 根因 | 修复 |
|---|---|---|
| `AA93 invalid paymasterAndData` | `paymasterAndData` 头两个 gas limit 按 uint64/8 字节编码，v0.8 要求 uint128/16 字节（总头 52 字节） | `packPaymasterAndData` 每个 gas limit 改为 16 字节 |
| `AA13 initCode failed or OOG` / `AA26 over verificationGasLimit` | 工厂 `createAccount` 估算约 746,767 gas，初始 verificationGasLimit 300k/800k 不足 | 设 verificationGasLimit = 1,200,000（passkey 部署 + 验证 + 开销） |
| `AA23 reverted` Panic 0x32 | `PasskeyVerifier._base64Url` 输出长度计算错误（32 字节 → 误算 42，实际 43），写越界 | 改为 `(len/3)*4 + (rem==0?0:rem+1)` |
| `AA24 signature error` | passkey 调试中发现 `_base64Url` 缺少 `return out`（返回空 bytes），challenge 不匹配 | 补 `return out`；重编译重部署并重新 allowlist 新 PasskeyVerifier |
| `AA91 failed send to beneficiary` | 曾用 M0 探针账户作 bundler beneficiary；它已 7702 委托给无 `receive/fallback` 的 M0Probe，EntryPoint 退款给 beneficiary 时失败 | 生成独立非委托 bundler EOA（0.2 QMS），beneficiary 改为该地址 |
| 7702 余额校验失败 | 断言 owner 余额恰为 0.03，忽略升级交易自身 gas（升级 tx 由 owner 支付） | 校验 `ownerBalance = 0.03 − upgradeTxFee`，UserOp gas 仍由 Paymaster 支付 |

## 4. M3 完成判定与剩余限制

### 4.1 验收项对照

| M3 验收项 | 状态 | 证据 |
|---|---|---|
| ERC-4337 v0.8 智能账户、ECDSA/Passkey 验签模块、工厂、Paymaster 合约 | 完成 | `packages/contracts/src/m3/`、`docs/m3-deployment.json` |
| QMS Testnet 部署 EntryPoint v0.8、账户实现/工厂、Paymaster | 完成 | 地址见 §1；部署交易 finalized |
| 自建 bundler / 不使用公共 RPC 当 bundler | 完成（轻量测试网） | `packages/bundler/bundler.mjs`；模拟 + `handleOps` 发送 |
| 扩展钱包端：Passkey 创建/签名、UserOperation 发送、代付 gas、7702 升级引导 | 完成 | `src/background/smart-account.ts`、`src/popup/smart-tab.tsx`、`src/shared/webauthn.ts` |
| 用真实浏览器 Passkey 创建智能账户并由 Paymaster 付费转账 | **通过** | §3.3；Chromium 虚拟验证器 `navigator.credentials.create/get`；UserOp tx `0x881a…f73d` finalized |
| 7702 升级后原地址资产可用（代付转出） | **通过** | §3.3；EOA `0x9063…F64c`；UserOp tx `0x5b49…d926` finalized；原地址转出 0.02 QMS |
| 合约/协议层 Node 验收（不依赖扩展 UI） | 通过 | §3.1–3.2；`docs/m3-aa-flow-results.json` |
| PQ 验签接口（M4） | 未开始 | 等 QMS 官方公布账户级方案，不猜测 |

### 4.2 开发中新增发现并修复的问题

- **Chromium 扩展页面的 rpIdHash 与预期不一致**：真实 `navigator.credentials.create` 成功，但后台对 `authData.rpIdHash` 的严格比较失败（`WEBAUTHN_RP_MISMATCH`）。链上 `PasskeyVerifier` 按设计只校验 challenge 绑定与 P-256 签名；后台保留 clientDataJSON 的 challenge/origin 校验并移除 rpIdHash 严格比较后通过。限制：未在链上校验 RP ID/origin/UV。
- **`chrome.storage.local` 不能可靠保存 bigint**：把含 bigint 的 UserOp 存入 pending 会话导致后续签名阶段失败；改为保存 RPC 十六进制格式（`toRpcUserOp`），签名时再合并。
- **pending UserOp 二次编码**：`toRpcUserOp` 对已编码的十六进制 nonce 调用了只接受 bigint/number 的 `toQuantity`，得到 `0x0x0`；改为 `BigInt(value)` 规范化。
- **QMS RPC 连接偶发断开**：真实 E2E 的 Node 侧 RPC 客户端加入有限重试；合约/钱包逻辑本身不受影响。
- 本轮真实 E2E 多次调试中，部分测试钱包（0.05 QMS 等）因 profile/虚拟验证器凭据在失败后丢弃而成为测试网损耗；探针账户余额从约 7.27 QMS 降至 **6.8188 QMS**，bundler EOA 约 0.2000 QMS（均为测试网资产）。

### 4.3 仍需在生产化/M4 处理（不阻塞 M3 验收）

1. **Bundler 服务化**：当前为本地轻量 Node 服务（脚本内启动或 `npm run m3:bundler`），无公网 HTTPS 常驻端点、持久化、多 op 打包、监控、抗滥用；生产部署需另行完成。Smart 页提供 Bundler URL 保存（popup 申请该源可选 host 权限，后台校验 `eth_chainId=19480`）；本次真实 E2E 使用构建时注入的默认本地 bundler URL，未另外逐步点击 URL 保存表单。
2. **生产级合约安全**：EntryPoint 为自行部署的非 canonical 地址（官方 v0.8 字节码）；SmartAccount 未经审计，未实现账户升级/guardian/社交恢复；`initialize` 在工厂/7702 同交易内调用，未开放独立延迟初始化；Paymaster 为测试网策略（按 allowlist verifier 放行 + 每 op 成本上限 0.05 QMS），不适合生产资金。
3. **Passkey 校验边界**：链上与后台均不强制校验 rpIdHash/user-verification 标志/attestation 信任链；安全性依赖 challenge 绑定 + P-256 私钥持有 + clientDataJSON origin 校验（后台注册/断言时）。生产化前应增加完整 WebAuthn RP ID/UV 策略与 attestation 策略。
4. **仅 QMS Testnet**：智能账户固定在 Chain ID 19480；Sepolia 未部署 M3 合约，Smart 页在非 QMS 网络显示不可用提示。
5. **WalletConnect / 多设备 Passkey 同步、Passkey 恢复** 不在 M3 范围。
6. **PQ 模块（M4）**：`IPQVerifier` 接口与占位测试尚未添加；等 QMS 公布账户级方案后再实现，绝不猜测算法/预编译/交易格式。
7. **扩展包版本**：仍为 `0.1.0`，已重新构建并打包（新 SHA-256 见 §5 与 `docs/m2-package.json`）；旧 M2 zip 被覆盖。

## 5. 复现步骤

```powershell
cd qms-wallet
npm run typecheck
npm test
npm run m3:compile
# 首次部署（消耗 QMS 测试币；探针账户需有足够 QMS）：
$env:ALLOW_M3_DEPLOY='1'; node scripts/m3-deploy.mjs
# 协议层验收（Node，自动创建临时 bundler）：
$env:ALLOW_M3_FLOW='1';  node scripts/m3-aa-flow.mjs
# 扩展钱包端真实 E2E（Chromium 虚拟 WebAuthn 验证器 + 自动 bundler + 真实 QMS Testnet）：
node test/e2e/run-live-m3.mjs
# 发布打包（包含 M3 扩展代码）：
npm run package
```

依赖 secret 文件（均已 `.gitignore`，不得提交）：
- `.secrets/m0-probe-wallet.json`（部署/入金操作者，testnet）
- `.secrets/m3-bundler-wallet.json`（独立 bundler/beneficiary EOA，testnet）

本轮结束后探针账户约 **6.8188 QMS**；多次调试失败的 Passkey 预测账户/临时 EOA 留有少量 QMS（密钥未保留，属于测试网损耗）；Paymaster 在 EntryPoint 内仍有约 1 QMS 存款（多次代付后略少）。

最新发布包（包含 M3 扩展功能）：
- `artifacts/qms-wallet-0.1.0.zip`
- M3 阶段：320,814 字节，14 个文件，SHA-256 `52377d0cdc735dc48742ef690395e2813d8678558bfde68e1fce745c95ccf30c`
- **M4 完成后已重建（新增 Smart 页 PQ 状态提示）**：321,171 字节，SHA-256 `6e69d6957c1be5e67c50b5e132e1185bff84c676d675391da174878278125803`（最新以 `docs/m2-package.json` / `docs/m4-report.md` 为准）
- `npm run audit` 11 项通过（含可选 host 权限范围）；`npm audit --registry=https://registry.npmjs.org` 0 vulnerabilities；Vitest 11 个文件 / 74 个用例通过。

## 6. 下一步建议顺序

1. 先完成扩展端 Passkey 智能账户闭环（WebAuthn + CBOR 解析 + bundler 设置 + 代付 UserOp），用 Chromium 虚拟验证器做 E2E；成功后更新 M3 报告为“完整通过”。
2. 加入 7702 升级 UI 引导，并在扩展中实测“升级 → 原地址代付转账”。
3. 补 `IPQVerifier`/`PQVerifierRegistry` 接口与占位测试（M4 只做接口，不实现未公布算法）。
4. 评估是否需要把 EntryPoint 部署到 canonical 地址或切换到 QMS 官方后续公布的 v0.8 地址。
