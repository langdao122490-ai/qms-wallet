# QMS Testnet — M0 实测结论（qms-findings）

- 探针日期：2026-12-28（UTC）
- 网络：QMS Testnet，Chain ID **19480**（`0x4c18`）
- RPC：`https://rpc.testnet.qms.finance`（公共 dRPC 端点）
- 浏览器 API：`https://testnet.qmsscan.io/api/v2`
- 复现：`npm run probe:m0`
- 只读/类型探测原始结果：[`m0-probe-results.json`](./m0-probe-results.json)；补充最终性采样：[`m0-finality-extra.json`](./m0-finality-extra.json)
- 资金探测（type 4 入块、合约部署、QMSScan 验证）：[`m0-funded-results.json`](./m0-funded-results.json)，脚本 `scripts/m0-funded.mjs`（需 `ALLOW_M0_FUNDED_BROADCAST=1`，默认拒绝广播）
- 性质：只读检查使用无资金临时账户；资金探测使用一个仅存在于测试网、私钥保存在 `.secrets/`（已忽略、未打印）的探针账户，在收到人工从官方水龙头领取的 10 QMS 后，向 **QMS Testnet（19480）** 广播了 4 笔测试交易（含 1 笔成功、1 笔回滚的 type 4 探测）。未使用或打印任何真实资产密钥。

## 0. 结论摘要

| 项目 | 状态 | 结论 |
|---|---|---|
| 链 ID / 客户端 | 已实测 | `0x4c18` / `19480`；`web3_clientVersion = Geth/v10.0.0/drpc` |
| 出块节奏 | 已实测 | 48 块样本均值 9.55s，但中位数 7s、范围 1–29s、标准差 8.1s；概率性明显，不能当固定 slot |
| `safe` / `finalized` | 已实测 | 常规采样两者相同，`finalized` 落后 `latest` 2 个块；曾单次看到 `safe` 比 `finalized` 前 1 块，未复现 → 钱包只用 `finalized` 标签 |
| 费用 | 已实测 | `eth_gasPrice` 恰好等于 `eth_maxPriorityFeePerGas + 2 × latest baseFee`；必须自己按 `2 × 下一块 baseFee + priority` 计算 `maxFeePerGas` |
| 估算与 20% 余量 | 已实测 | 简单转账估算 21000，+20% = 25200；零余额地址估算仍可成功 → 余额检查必须钱包自己做 |
| 预部署合约 | 已实测 | Multicall3、CREATE2 deployer、Permit2 在 `latest` 与 `0x0` 均有代码 |
| ecrecover / P-256 | 已实测 | `0x01` 正常；`0x100` 的 P-256 预编译**存在且验签有效签名返回 1**，篡改摘要返回空 |
| BLS12-381 预编译 | 已实测 | `0x0b`–`0x11` 用有效向量均验证通过 |
| KZG `0x0a` | 未探测 | 需要有效 KZG trusted-setup 向量；未据此判断存在或缺失 |
| debug/trace 命名空间 | 已实测 | 公共 RPC 对 `debug_*`、`trace_block`、`txpool_status` 返回 dRPC 错误码 35 “method is not available on free plan” |
| type 3 | 已实测 | 本地可正确解码的 EIP-4844 签名交易被 RPC 拒绝：`-32602 failed to decode signed transaction`（文档写 `-32003`，见 §9） |
| type 4 | **已实测成功** | 无资金时先通过解码/类型校验到达余额检查；到账后真实 type 4 自授权交易 `0x012e…54fc` 在块 241861 成功并 finalized，EOA 代码变为 `0xef0100‖M0Probe`，委托调用 `setValue` 生效 |
| EIP-7702 回滚语义 | 已实测 | 首次 type 4 因委托目标无 `receive/fallback` 执行回滚（块 241857），但 delegation designator 与 nonce 仍保留（EIP-7702 规定）；随后新 type 4 成功。钱包必须提示“执行失败也可能已升级/消耗授权 nonce” |
| 合约部署 + QMSScan 验证 | **已实测成功** | `M0Probe` 部署于 `0xab6160c12531322503f4474a2e9cf624e0fde4db`（块 241853，finalized）；QMSScan v2 standard-input 验证在约 7.3s 后 `is_verified=true` |
| 水龙头 | 需人工验证 | 页面/API 可达；`startSession` 无 token 返回 `INVALID_CAPTCHA`；需在浏览器中由人完成 Turnstile。M0 由用户人工领取 10 QMS 后解阻 |
| 交易历史 API | 已实测 | Blockscout v2 的 stats / transactions / withdrawals 均 200；无提款记录的地址可能返回 200 空 body，客户端必须容忍 |
| 区块奖励 / 无交易余额变化 | 已实测（机制） | 每个样本块都有 `withdrawals`，奖励在下一块以 EIP-4895 withdrawal 形式发给矿工/fee recipient；余额刷新与历史必须单独合并 withdrawals |

## 1. 链与客户端基础

| 调用 | 结果 |
|---|---|
| `web3_clientVersion` | `Geth/v10.0.0/drpc` |
| `eth_chainId` | `0x4c18`（19480） |
| `net_version` | `19480` |
| `eth_syncing` | `false` |
| `eth_protocolVersion` | `0x5` |
| `eth_mining` / `eth_hashrate` | `false` / `0x0`（RPC 节点的字段，与 PoUW 全网是否出块无关） |
| `eth_getProof` | 正常返回（公共 RPC 可用，但钱包不依赖它） |
| `rpc_modules` / `admin_nodeInfo` | `-32601 method is not available` |
| `debug_traceBlockByNumber` / `debug_traceTransaction` / `trace_block` / `txpool_status` | 错误码 `35`，`method is not available on free plan` |

另核对 ethereum-lists/chains `_data/chains/eip155-19480.json`（GitHub API 源码）：`chainId=19480`、`networkId=19480`、`shortName=qmstest`、`nativeCurrency={QMS,18}`、RPC/WSS/faucet/explorer 与用户给定及官方文档一致。

## 2. 出块节奏（PoUW 概率性）

样本：块 **241721–241768**（48 块，含交易），相邻时间差 47 个：

- 均值 **9.55s**，中位数 **7s**，最小 **1s**，最大 **29s**，标准差 **8.1s**，总跨度 449s。
- 四次完整探针运行的均值在 9.3–10.9s 间波动，中位数 6–9s；与“目标 10s、概率性、非固定 slot”一致。
- 样本块交易数均值 62.85、最多 166；gas 使用率均值 16.85%、最高 42.67%（未观察到 >50% 的块）。
- 由于样本 gas 使用率均低于 50% target，样本内 base fee 一直是最小值 **8 wei**，因此本次没有在实时网络观察到 base fee 上升；EIP-1559 下一块公式在 47 个父子块对上全部命中（实际子块 base fee == 公式预测，包括 42.67% 使用率的父块）。
- 钱包不得显示“还有 N 秒”类倒计时，也不得以 `block.timestamp` 或固定 slot 做超时假设。

## 3. 最终性

主探针每 5s 采样一次，共 8 次（约 40.6s）：

- 8 次 `safe` 与 `finalized` 的块号与 hash 全部相同；`latest - finalized` 每次均为 **2 个块**。
- 采样期间（40.6s）`latest` 从 241768 推进到 241771，`finalized` 从 241766 推进到 241769，两者各前进 3 个块；没有“固定 20s 倒计时”的证据，只能以 `eth_getBlockByNumber('finalized')` 为准。
- 补充探针（`m0-finality-extra.json`）：每 2s 一次，共 15 次，全部 `safe == finalized`，`latest - finalized` 在 2 个块。
- 但 M0 期间有一次较早运行的单样本显示 `latest=241745, safe=241744, finalized=241743`（`safe` 比 `finalized` 前 1 块），随后样本恢复相同。这不影响“用 `finalized` 标签判定完成”的设计；不能依赖 `safe == finalized`，也不能仅凭 `safe` 判定完成。

**钱包规则**：交易状态只用 `pending`（未见 receipt）/ `included`（有 receipt 且 `blockNumber > finalizedBlock`）/ `finalized`（`blockNumber <= finalizedBlock`）；revert 的 included 交易最终标记 `reverted`，不算成功。

## 4. 费用：`eth_gasPrice` 与 base fee 的关系

采集时最新块 241771：

| 字段 | 值 |
|---|---|
| `latest.baseFeePerGas` | 8 wei = 0.000000008 gwei |
| 预测下一块 base fee | 8 wei |
| `eth_gasPrice` | 107,624,114 wei = 0.107624114 gwei |
| `eth_maxPriorityFeePerGas` | 107,624,098 wei = 0.107624098 gwei |
| `gasPrice - 2 × latestBase` | 107,624,098 wei，恰好等于 priority |
| `gasPrice == priority + 2 × latestBase` | **true** |
| 文档 QMS 规则 `2 × nextBase + priority` | 2×8 + 107,624,098 = **107,624,114 wei** |

`eth_feeHistory(5, 'latest', [25,50,75])` 可用：返回 5 个块的 gasUsedRatio（0.006–0.417）、下一块 baseFee（8 wei）和 priority 分位（约 0.1076–0.1399 gwei，其中一笔样本为 0.000000001 gwei）。

注意：本样本 base fee 极小（8 wei），所以“错误地直接用 `eth_gasPrice` 当 maxFee”与“正确按 2×nextBase + priority”恰好数值相同，都是 107,624,114 wei。**这不能证明两种策略等价**；当 base fee 上升时，`2 × nextBase` 项才产生可见余量。M1 必须用 mock base fee（如 10 gwei / 100 gwei）单测区分。

## 5. Gas 估算

| 用例 | 估算 gas | +20%（向上取整） |
|---|---|---|
| 零地址自转，value 0 | 21000 | 25200 |
| 零地址转 `0x…dEaD`，value 1 wei | 21000 | 25200 |
| 近期交易发送方（有余额）普通转账 value 0 / 1 wei / 自转 | 21000 | 25200 |

- 即使发送方余额为 0，`eth_estimateGas` 仍返回 21000；估算成功不代表交易能支付费用或成功上链。钱包必须独立做余额预检（`value + gasLimit × maxFeePerGas` + 待确认占用）。
- 估算结果是当前状态相关的“接近最小成功 gas”；实际 gas limit 统一 `ceil(estimate × 1.20)`，并保留用户手动调高入口。
- 公共 RPC 没有 `debug_trace*`，不能用 trace 做失败原因分析；M1 模拟以 `eth_estimateGas`/`eth_call` 的 revert 数据为准。

## 6. 预部署合约

| 合约 | 地址 | latest 代码字节数 | 块 0 代码字节数 | keccak256(code) |
|---|---|---:|---:|---|
| Multicall3 | `0xcA11bde05977b3631167028862bE2a173976CA11` | 3808 | 3808 | `0xd5c15df687b16f2ff992fc8d767b4216323184a2bbc6ee2f9c398c318e770891` |
| CREATE2 deployer | `0x4e59b44847b379578588920cA78FbF26c0B4956C` | 69 | 69 | `0x2fa86add0aed31f33a762c9d88e807c475bd51d0f52bd0955754b2608f7e4989` |
| Permit2 | `0x000000000022D473030F116dDEE9F6B43aC78BA3` | 9152 | 9152 | `0xc67d1657868aa5146eaf24fb879fb1fdec3d2d493b3683a61c9c2f4fb2851131` |

三者在 `latest` 与 `0x0` 均可通过 `eth_getCode` 读取，余额均为 0；与官方 “Tools and wallets” 页面地址一致。

## 7. 预编译实测

使用 `eth_call` 调预编译地址，按规范构造输入并比对输出。“不存在”的地址调用会成功返回空数据 `0x`，所以每个结论都基于已知正确输出（或已知规范错误）而非仅看调用是否报错。

| 地址 | 名称 | 结论 | 证据 |
|---|---|---|---|
| `0x01` | ecrecover | **可用** | 临时密钥签名 → 预编译恢复地址 == 签名者 |
| `0x02` | SHA-256 | 可用 | `"abc"` 输出匹配 Node `sha256` |
| `0x03` | RIPEMD-160 | 可用 | 输出匹配 Node `ripemd160`（左补 12 字节 0） |
| `0x04` | identity | 可用 | 回显输入 |
| `0x05` | modexp | 可用 | `3^5 mod 7 = 5` |
| `0x06` | bn256Add | 可用 | 两个无穷远点 → 64 字节 0 |
| `0x07` | bn256ScalarMul | 可用 | 无穷远点 × 0 → 64 字节 0 |
| `0x08` | bn256Pairing | 可用 | 空输入 → 32 字节 1 |
| `0x09` | blake2f | 可用 | EIP-152 测试向量 5（rounds=0）输出精确匹配 |
| `0x0a` | KZG point evaluation | **未判定** | 需要有效 KZG trusted-setup 向量；不是“确认不存在” |
| `0x0b` | BLS12-381 G1ADD | 可用 | 两个无穷远点 → 128 字节 0 |
| `0x0c` | BLS12-381 G1MSM | 可用 | 单点 `(mapped G1, scalar=1)` → 原点 |
| `0x0d` | BLS12-381 G2ADD | 可用 | 两个无穷远点 → 256 字节 0 |
| `0x0e` | BLS12-381 G2MSM | 可用 | 单点 `(mapped G2, scalar=1)` → 原点 |
| `0x0f` | BLS12-381 pairing | 可用 | 单对 `(mapped G1, mapped G2)` 返回 32 字节 0（非 1，符合非平凡配对预期）；空输入会得到 `PrecompileError`，不是缺失证据 |
| `0x10` | BLS12-381 map Fp→G1 | 可用 | 64 字节 0 → 128 字节 G1 点 |
| `0x11` | BLS12-381 map Fp2→G2 | 可用 | 128 字节 0 → 256 字节 G2 点 |
| `0x100` | P-256 / secp256r1 (EIP-7951) | **可用** | 160 字节输入 `hash‖r‖s‖x‖y`；有效签名返回 32 字节 `…01`；篡改摘要返回空 `0x`，符合 EIP-7951 |

**对 M3 的直接意义**：QMS Testnet 的 Osaka 执行层已提供 EIP-7951 的 P-256 预编译（地址 `0x100`，EIP 规定 6900 gas），Passkey/WebAuthn 验签模块可以优先走预编译，不必仅依赖 Solidity 软实现。仍待 M3 实测该预编译在 ERC-4337 验证阶段的实际 gas 与 bundler 规则兼容性。

## 8. 交易类型与广播探测

### 8.1 已入块样本观察

48 个块（3,017 笔交易）中：

- type 0：1539 笔；type 2：1478 笔。
- 未在样本中观察到 type 1 或 type 4；这不代表网络不支持，仅说明这段时间的公开流量没出现。

### 8.2 原始交易探测（同一新生成、无资金、临时私钥）

| 探测 | 本地结果 | RPC 响应 |
|---|---|---|
| type 2 对照 | 合法 EIP-1559 签名交易 | `-32003 insufficient funds for gas * price + value: have 0 want 200000000000000` |
| type 3 | 151 字节，按 EIP-4844 字段手工 RLP 编码；viem `parseTransaction` 识别为 `eip4844` | `-32602 failed to decode signed transaction` |
| type 4 | 208 字节，1 条签名授权（EIP-7702），viem 签名并序列化 | `-32003 insufficient funds for gas * price + value: have 0 want 200000000000000` |

解释：

- **type 4（无资金阶段）**：RPC 已接受交易格式并进入余额检查（与 type 2 对照组相同错误），说明类型/解码/授权列表解析通过。到账后的完整验证见 §8.3。
- **type 3**：网络拒绝是确定的，但实測错误码/信息与官方文档不同：文档称 `-32003 transaction type not supported`，实測为 `-32602 failed to decode signed transaction`。可能是 RPC 前端在解码阶段就拒绝类型 3。无论错误码为何，钱包绝不构造 type 3；实现中应对 `0x03` 做显式禁止并在测试中断言。

### 8.3 资金到账后的真实广播（全部 finalized）

用户于 2026-12-28 向探针地址人工领取了 10 QMS。随后 `scripts/m0-funded.mjs` 广播并跟踪了以下交易（原始数据见 [`m0-funded-results.json`](./m0-funded-results.json)）：

| 步骤 | 交易 hash | 块 / finalized | 状态 | gasUsed / gasLimit | 说明 |
|---|---|---|---|---|---|
| 部署 `M0Probe`（type 2，CREATE） | `0x3ff066bb1c6a2b040a960165ff9e21c963a70b0d827bb4842d86072a59097993` | 241853 / 241853 | success | 131,799 / 159,486（估算 132,905 + 20%） | 合约地址 `0xab6160c12531322503f4474a2e9cf624e0fde4db`；部署前有效 maxFee=0.107624112 gwei |
| type 4 第一次尝试（空 calldata） | `0xb05d4ddeb6ee7e9ff32f6710b696f50ec8b4014bd643536b241cb585d490c6d3` | 241857 / 241857 | **reverted** | 36,855 / 150,000 | 自授权 `nonce=2`；授权已生效并写入 `0xef0100‖M0Probe`，随后对无 `receive/fallback` 的目标执行空 calldata 调用导致回滚，但 delegation 与 nonce 未回滚（符合 EIP-7702） |
| type 4 第二次尝试（`setValue(42)`） | `0x012ea9a36eccda68184f154744fb7d1dbf5f3e2cb376ed42465d8469889354fc` | 241861 / 241861 | **success** | 57,951 / 200,000 | 自授权：tx.nonce=3，authorization.nonce=4，delegate=`M0Probe`；`eth_getCode(EOA)=0xef0100ab6160c12531322503f4474a2e9cf624e0fde4db`；`value()` 读到 42 |
| 通过已委托 EOA 调用 `setValue(77)`（type 2） | `0xeb787990ec7c7ff3cfbc99f79a5fd05a1fe850e73f1e46098f5fef54e39b29a4` | 241865 / 241865 | success | 28,351 / 34,438（估算 28,698 + 20%） | `value()=77`，storage slot 0 = `0x4d`，EOA nonce=6，delegation 仍有效；1 条 `ValueChanged` log |

**关键结论**

1. **type 4 在 QMS Testnet 可被接受、入块、执行并 finalized**，不只是格式通过。
2. **自授权 nonce 规则**：EIP-7702 的授权列表在发送者 nonce 自增之后处理；当 sender == authority 时，`authorization.nonce` 必须是 `tx.nonce + 1`（实测 tx.nonce=3 / auth.nonce=4 成功；第一次尝试 tx.nonce=1 / auth.nonce=2 也确实生效）。M3 的 7702 升级流程必须按此实现并测试。
3. **执行回滚不回滚授权**：第一次 type 4 的授权状态在回滚后仍然生效，账户多消耗了 nonce 与 gas。钱包/智能账户流程必须提示：type 4 执行失败可能已经完成委托或消耗授权 nonce，不能简单按“交易失败=状态未变”处理。
4. 委托后的地址仍可用原 EOA 私钥发起普通 type 2 交易并执行委托代码（`setValue(77)` 成功），验证了“7702 升级后原地址资产/控制权仍可用”的基础路径。
5. 合约部署和 QMSScan 验证均成功：`POST https://testnet.qmsscan.io/api/v2/smart-contracts/{address}/verification/via/standard-input`（multipart：`compiler_version=v0.8.39+commit.ce47f2c8`、`contract_name=M0Probe`、`license_type=mit`、`files[0]=standard-input.json`）返回 `Smart-contract verification started`；约 7.3s 后 `/api/v2/smart-contracts/{address}` 显示 `is_verified=true`、`is_fully_verified=true`。
6. 探针账户余额：广播前 10 QMS（到账后首笔部署前为 10 QMS；完整脚本重跑前为 9.99998184876419533 QMS），最终约 9.99997256058868562 QMS，M0 总花费约 0.0000184 QMS（含一次回滚的 type 4 尝试）。

## 9. 水龙头、资金与 M0 完成状态

### 9.1 水龙头

- 水龙头页面 `https://faucet.testnet.qms.finance/`：HTTP 200，前端为 `@pow-faucet-client 2.6.0`。
- `GET /api/getFaucetConfig?cliver=2.6.0` 返回：`minClaim=1 QMS`、`maxClaim=10 QMS`、`requiredForStart=true`、Captcha provider `turnstile`；每次请求 10 QMS，最多 4 次/24h（与官方文档一致）。
- 用真实 Chrome（Playwright，headed，全新 profile）打开页面，可见 “Verify you are human” Turnstile 复选框。**没有用自动化点击或绕过人机验证**。
- `POST /api/startSession`（无 token）返回：`{"status":"failed","failedCode":"INVALID_CAPTCHA","failedReason":"captcha check failed: captcha token missing"}`。
- 用户随后在浏览器中人工完成水龙头验证，向探针地址发送 10 QMS；到账后继续执行资金探测。水龙头对自动化代理仍是“需人工”状态。

**探针地址（公开、仅测试网）**：

```text
0xC9C35C7bE2559C085640Bb21f5BB60e87cF4750D
```

该地址的私钥由探针脚本生成并仅保存在 `qms-wallet/.secrets/m0-probe-wallet.json`（`.gitignore` 已忽略，未打印、未提交）。该账户已因 type 4 自授权而处于委托状态（`0xef0100‖M0Probe`），只用于 QMS Testnet M0 探测，不得转入真实资产。

### 9.2 资金探测结果

| 项目 | 结果 |
|---|---|
| 到账 | 10 QMS（`eth_getBalance` 实测 `0x8ac7230489e80000`） |
| 部署交易 | `0x3ff066bb…097993`，块 241853，success，finalized |
| 部署合约 | `M0Probe` = `0xab6160c12531322503f4474a2e9cf624e0fde4db`，运行时代码 363 字节 |
| QMSScan 验证 | `is_verified=true`、`is_fully_verified=true`，编译器 `v0.8.39+commit.ce47f2c8` |
| 首次 type 4（空 calldata） | `0xb05d4dde…90c6d3`，块 241857，reverted，type=`0x4`，finalized；授权仍生效，nonce 推进 |
| 第二次 type 4（`setValue(42)`） | `0x012ea9a3…9354fc`，块 241861，success，type=`0x4`，finalized；委托生效且 `value()=42` |
| 委托后普通调用 | `0xeb787990…b29a4`，块 241865，success，finalized；`setValue(77)` 后 `value()=77`、storage slot 0=`0x4d` |
| M0 总花费 | 约 0.0000184 QMS（含回滚尝试）；最终余额约 9.99997256 QMS |

### 9.3 M0 检查清单（全部完成）

- [x] `eth_chainId`、客户端版本
- [x] 出块节奏、`finalized` 推进
- [x] `eth_feeHistory`、`eth_gasPrice` 与 baseFee 关系
- [x] 简单转账 `eth_estimateGas` 与 +20% 计算
- [x] 预部署合约代码检查
- [x] ecrecover、P-256 及主要预编译实测
- [x] type 4 格式通过解码/类型校验；type 3 被拒绝
- [x] 有资金的 type 4 交易实际入块并观察 finalized
- [x] 部署测试合约 `M0Probe` 并调用
- [x] QMSScan 源码验证

**M0 结论：完成。** 已具备进入 M1 的实测依据；M1 仍需解决水龙头自动化（人工领水或由用户提供测试币）才能完成真实网络 E2E 的收款/转账部分。

## 10. 浏览器 API 实测（供 M1 历史设计使用）

`https://testnet.qmsscan.io/api/v2`：

| 端点 | 结果 | 关键字段/备注 |
|---|---|---|
| `GET /stats` | 200 | `average_block_time`、`finalized_block_number`、`gas_prices`、`total_blocks` 等 |
| `GET /withdrawals` | 200 | `items[]`：`amount`（wei 十进制字符串）、`block_number`、`receiver.hash`、`index`、`timestamp`、`validator_index` |
| `GET /transactions/{hash}` | 200 | 含 `status`（示例 `ok`）、`finality`（示例 `finalized`）、`result`、`type`、`block_number`、`fee`、`from`、`to`、`authorization_list`、`transaction_types`、`method` |
| `GET /addresses/{address}/transactions` | 200 | `items[]` + `next_page_params`；每项字段与交易详情类似 |
| `GET /addresses/{address}/withdrawals` | 200 | `items[]`，字段：`amount`、`block_number`、`index`、`timestamp`、`validator_index` |
| `GET /addresses/{address}` | 200 | `coin_balance`、`has_beacon_chain_withdrawals` 等 |
| `POST /smart-contracts/{address}/verification/via/standard-input` | 200 | multipart 上传 standard-input JSON；实测 `M0Probe` 约 7.3s 后 `is_verified=true`、`is_fully_verified=true`（详见 §8.3、§9） |
| `GET /smart-contracts/{address}` | 200 | 验证状态轮询：`is_verified`、`is_fully_verified`、`name`、`compiler_version` 等 |

注意：对某个没有 withdrawal 的普通地址请求 `/addresses/{address}/withdrawals` 时，观察到过一次 **HTTP 200 空 body**（`JSON.parse` 报错），因此历史客户端必须把空 body、非 JSON、429、5xx 都当作“该来源暂不可用”，不能崩溃或据此推断余额。

## 11. 区块奖励 / 无交易余额变化

- 样本 48 个块全部带 `withdrawals`；例如块 241721（`txCount=25`）的矿工/fee recipient 为 `0x0000000000000000000000000000000000000101`，同一个块的 withdrawals 向 `0x…0103` 支付 34.514715412 QMS 和 2.465336815 QMS。下一块才支付上一块奖励的机制与官方 “Explore a block” 文档一致。
- `/api/v2/withdrawals` 首项（采样时块 241771）：`receiver=0x…0102`，`amount=4.930659531000000000 QMS`。
- 样本中所有块都有交易，**没有观察到“零交易但仅 withdrawal”的块**；不能据此声称已实测零交易增发。机制层面已确认：余额变化来源包含交易与 withdrawals 两类，`eth_getBalance` 不区分来源。
- 另观察：`mixHash` 在 48 个块全部为 `0x00…00`，`difficulty` 全部为 `0x0`，`nonce` 全部为 `0x0000000000000000`（与 PREVRANDAO 恒为 0、无传统 PoW nonce 的说明一致）；不要把这些字段当随机数或 PoW 难度来源。
- M1 必须：余额始终通过 `eth_getBalance` 获取；历史合并 `/transactions` 与 `/withdrawals`，将后者展示为“区块奖励/提款（无交易）”；绝不通过“交易列表求和”计算余额。

## 12. 官方文档对照与差异

已查阅（2026-12-28）：

- [Network and RPC](https://docs.qms.finance/for-developers/network-and-rpc/)：与实测参数一致。
- [EVM Compatibility](https://docs.qms.finance/for-developers/evm-compatibility/)：type 0/1/2/4 支持、type 3 拒绝、`safe`/`finalized` 同义、gasPrice 公式、估算 +20%、PoUW 概率出块、Osaka 自创世、无 debug/trace、当前仅标准 ECDSA、无账户级 PQ 升级。
- [Tools and wallets](https://docs.qms.finance/for-developers/tools-and-wallets/)：三个预部署合约地址与实测一致。
- [Explore a block](https://docs.qms.finance/onboarding/explore-a-block/)：withdrawals、奖励、最终性展示。
- [Releases](https://docs.qms.finance/overview/releases/)：当前 Testnet 2 = QMS v1；PQ 时间表取决于硬件/标准/以太坊。
- [The Race for Post-Quantum Blockchain Security](https://qms.finance/news/qms-leading-the-race-for-post-quantum-security)（2026-12-15）：PQ 账户将以 ERC-4337 智能账户形式提供，要求每笔操作带 PQ 签名，**预计 2027 Q1**；原生 PQ 交易与验签预编译在路线图上。
- [QMS Testnet 2, Post-Quantum Security, the Road to Mainnet](https://qms.finance/news/testnet-2-post-quantum-security-and-the-road-to-mainnet)（2026-12-10）：智能账户仍在设计，正在评估签名/合约验证成本、HSM/KMS 兼容性；主网目标 2027 Q1 或 Q2。
- 官方文档/新闻**没有**公布：账户级 PQ 算法参数、PQ 预编译地址、EntryPoint v0.8 的具体部署地址、bundler/Paymaster 服务、主网链 ID。M3/M4 将把它们保留为开放问题。

实测与文档的差异/补充：

1. type 3 实测错误是 `-32602 failed to decode signed transaction`，文档写 `-32003 transaction type not supported`；都表示拒绝，但错误路径不同。
2. 有一次 `safe` 比 `finalized` 新 1 块；文档称二者恒等。钱包只信 `finalized`。
3. 官方文档称“估算值加 20%”，实测简单转账估算 21000，对应 25200；但零余额地址也能估算成功，文档未强调这一点，钱包需自行做余额检查。
4. 公开 RPC 的 debug/trace 限制实际是 dRPC 业务码 35（不是 JSON-RPC 标准错误码），客户端做能力探测时需同时容忍两者。

## 13. 参考：探针脚本做了什么

`scripts/m0-probe.mjs`：

- 读取 `QMS_RPC_URL` / `QMS_EXPLORER_URL`（默认官方 Testnet），不读取真实密钥；
- 取基础链信息、最近 48 个块、8 次最终性采样、费率与 feeHistory、5 组 estimateGas、预部署代码、`debug/trace` 能力、预编译向量（临时密钥/临时 P-256 密钥对/固定公开 EIP 测试向量）、原始 type 2/3/4 探测、Blockscout API；
- 结果写 `docs/m0-probe-results.json`；失败会记入 `errors` 而不伪造成功。
- 原始 type 3/4 探测的临时私钥只在进程内生成，不落盘；探针地址余额为 0，因此这些探测不可能转移资产。

## 14. M1 真实网络运行补充观察（2026-12-28）

- **dRPC 负载均衡瞬时滞后**：M1 live E2E 中，刚广播的 QMS Testnet 交易在一个后端仍返回 `eth_getTransactionReceipt = null`，随后同一 hash 在下一个请求即有 receipt；独立请求的 `finalized` 高度也有一次短暂落后于扩展 UI 已显示的 finalized。钱包通过继续轮询处理，不把单次 null/旧高度当作失败。脚本验收用短重试避免误报；这属于公共负载均衡端点行为，不是链上回滚。
- **EIP-7702 委托账户的收款语义**：M0 探针 EOA 已委托给 `M0Probe`，而 `M0Probe` 没有 `receive/fallback`。M1 测试最初尝试向该地址普通转账 0.05 QMS 时，`eth_estimateGas` 按预期回滚，钱包正确阻断发送（未广播）；随后改用普通非委托地址完成 live 验收。结论：向已委托的 EOA 发送原生资产会执行其委托代码，是否能收款取决于委托实现。
- **M1 live QMS Testnet 验收交易**：扩展发送 `0xeb17e5757bf8b72bbca470bb017a1bbea35ca900ead2e028df8076a61edcf556`，块 242111，`finalized` 块达到 242112；`status=0x1`，`gasUsed=21000`，`effectiveGasPrice=107,624,105 wei`。该交易同时出现在 QMSScan `/api/v2/addresses/{address}/transactions` 中，证明真实 Blockscout 历史与本地记录合并路径可用。
- **Sepolia 的 EIP-7702 现实案例**：常见测试地址 `0x70997970C51812dc3A010C7d01b50e0d17dc79C8` 在 Sepolia 上已被他人委托（`eth_getCode = 0xef0100e4bb…72feb`），向其普通转账的 `eth_estimateGas` 返回 `execution reverted`。M1 钱包因此正确阻断发送、未广播；Sepolia 验收随后改用无代码的 `0x…dEaD` 地址。
- **Sepolia 只读路径**：`https://ethereum-sepolia-rpc.publicnode.com` 返回 `eth_chainId=0xaa36a7`（11155111），RPC 余额读取可用。`https://eth-sepolia.blockscout.com/api/v2/...` 对服务端请求返回 Cloudflare 403（HTML challenge）；Etherscan V2 `https://api.etherscan.io/v2/api` 无 key 时返回 `Missing/Invalid API Key`。因此 Sepolia 历史实现为可选 Etherscan V2 key；无 key 时只显示本地记录与降级提示，余额仍走 RPC。
- **Sepolia 真实转账验收（2026-12-28）**：测试钱包 `0xAD7c62f3FfD4baD6a775F55C3Bc5f888f172B9b5` 收到用户转入的 0.05 Sepolia ETH 后，通过扩展导入并发送 0.01 ETH 到 `0x…dEaD`：`0x77311cec20f8d06f1c64c40c902459257e3de5de484cce903dca204311e8e14a`，块 **12430644**，`status=0x1`，`gasUsed=21000`，`effectiveGasPrice=0xde6cc`（911,052 wei）；广播 15:08:22 UTC，UI 记录 finalized 15:23:15 UTC（约 14 分 53 秒），独立 RPC `finalized` 高度 **12430653**。结果见 `docs/m1-live-sepolia-results.json`。
