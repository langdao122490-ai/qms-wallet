# QMS Wallet — M4 阶段报告（PQ 验签接口、占位测试与迁移说明）

日期：2026-12-29（UTC）  
状态：**M4 接口阶段完成。** 仅定义算法无关的 PQ 验签接口、占位合约、费用估算钩子、占位测试与迁移说明；**未实现任何 PQ 算法，未部署 PQ verifier，未启用任何 PQ 路径。**

## 1. 官方信息核对（2026-12-29）

核对 QMS 官方文档/公告（见 [`pq-migration.md`](./pq-migration.md) §1）：

- 当前 QMS Testnet 执行层仍为标准 secp256k1/ECDSA；账户级 PQ 不在当前版本。
- 官方方向：PQ 账户将通过 **ERC-4337 智能账户**提供，要求每笔操作带 PQ 签名，**预计 2027 Q1**；原生 PQ 交易签名与验签预编译仍在路线图上。
- 智能账户方案仍在设计：候选签名方案、验证成本、HSM/KMS 兼容性均在评估；**算法、参数、预编译地址/gas、账户接口、迁移细节均未公布**。
- 最终性层的 ML-DSA-44 + Ed25519 混合签名是**最终性层**特性，不是账户级验签方案，未用于本阶段实现。
- 本次未发现 QMS 官方新发布的账户级 PQ 规范。官方来源均未给出可直接实现的参数，因此没有接入任何具体算法。

## 2. 交付内容

| 交付 | 位置 | 说明 |
|---|---|---|
| PQ 验签接口 | `packages/contracts/src/m4/IPQVerifier.sol` | `IPQVerifier is ISignatureVerifier`：`schemeId()`、`verify(bytes32 digest, bytes publicKey, bytes signature)`；`verifierData` 为不透明公钥字节；`PQVerifierBase` 仅做 `validate` 适配 |
| 占位 verifier | `packages/contracts/src/m4/PQVerifierStub.sol` | 所有入口 `revert PQ_NOT_CONFIGURED()`；不实现任何算法；不得注册为有效 verifier |
| 注册表接口 | `packages/contracts/src/m4/PQVerifierRegistry.sol` | 以不透明 `bytes32 schemeId` 注册/移除 verifier；`schemeId=0` 保留为未注册；owner 控制；注册时 `staticcall schemeId()` 拒绝 EOA/占位 stub；**本阶段未部署**，初始为空 |
| 编译产物 | `packages/contracts/artifacts/m4/` | `npm run m4:compile`；含 ABI/bytecode；`index.json` 标记 `interface-only; awaiting QMS account-level PQ scheme specification` |
| SDK 费用钩子 | `packages/sdk/src/pq-cost.ts` | `estimatePQVerificationOverhead` 完全由调用方传入 `signatureBytes / publicKeyBytes / calldataGasPerByte / verificationGas / otherUserOpGas`，计算 `calldataGas` 与 `totalAdditionalGas`；无任何算法默认值；`getPublishedPQScheme()` 当前总是抛错 |
| 占位测试 | `test/unit/pq.test.ts` | 5 个用例：费用公式（合成数字，不是 QMS 参数）、非法输入拒绝、`getPublishedPQScheme` 必须抛错、M4 源码不得含算法名/预编译地址、stub/registry ABI 与 artifacts 状态检查 |
| 迁移说明 | `docs/pq-migration.md` | 官方事实/未公布清单、接口说明、Runbook、DoD、禁止事项 |
| 钱包状态提示 | Smart 页 `smart-pq-status` | 仅文案：“接口已就绪；在 QMS 公布账户级方案前不会启用任何 PQ 算法。”不提供任何 PQ 操作 |

### 2.1 接口要点

- `validate(userOpHash, signature, verifierData)` 沿用 `ISignatureVerifier` 的 ERC-4337 validationData 语义（0=有效，1=无效）；`verifierData` 用于携带 PQ 公钥字节，`signature` 为 PQ 签名。具体编码由未来官方规范定义，当前不假设。
- 注册表只存不透明 `schemeId → verifier`；不包含任何默认 schemeId、预编译、算法或 gas 常数。
- 费用钩子只做通用数学：`calldataGas = (signatureBytes + publicKeyBytes) × calldataGasPerByte`，`totalAdditionalGas = calldataGas + verificationGas + otherUserOpGas`。当前未接入实际 UserOp 费用估算，因为没有启用 PQ 路径；QMS 公布参数并完成 verifier 后，应把实测值接入 UserOp/Paymaster 费用与上限。

## 3. 验证结果

| 项目 | 结果 |
|---|---|
| `npm run m4:compile` | 通过：`PQVerifierRegistry` 1,051 bytes、`PQVerifierStub` 441 bytes（solc 0.8.39, optimizer 200, `prague`） |
| `npm run typecheck` | 通过 |
| `npm test` | **12 个测试文件 / 79 个用例全部通过**（新增 `pq.test.ts` 5 个用例） |
| `npm run audit` / `npm run package` | AUDIT PASS；重新生成 zip（含 Smart 页 PQ 状态提示） |
| `npm audit --registry=https://registry.npmjs.org` | 0 vulnerabilities |
| 真实链上广播 | **无**（M4 未部署/未广播任何 PQ 合约；未使用测试币） |
| M3 live E2E | 未重跑（M4 未改 M3 合约/流程；Smart 页仅新增只读状态提示） |

最新发布包：

- `artifacts/qms-wallet-0.1.0.zip`，321,171 字节，14 个文件
- SHA-256：`6e69d6957c1be5e67c50b5e132e1185bff84c676d675391da174878278125803`

## 4. 明确未做（M4 之后、等 QMS 官方规范）

1. 任何具体 PQ 算法实现（不限于 ML-DSA、LMS、SLH-DSA、Falcon、SPHINCS+ 等——均未被 QMS 宣布为账户级最终方案）。
2. 任何 PQ 预编译地址、输入输出布局、gas 常数、公钥/签名长度、schemeId 取值。
3. PQ verifier 或 registry 在 QMS Testnet 的部署；PQ UserOp 构造/签名/费用路径；混合签名账户或账户升级合约。
4. 任何“已抗量子/PQ 已启用”的用户声明。

QMS 公布正式规范后，按 [`pq-migration.md`](./pq-migration.md) §3 Runbook 接入，并在 M4 完成判定清单全部打勾后再标记为完整 PQ 支持。

## 5. 官方来源（核对日期 2026-12-29）

- EVM Compatibility：https://docs.qms.finance/for-developers/evm-compatibility/
- The Race for Post-Quantum Blockchain Security（2026-12-15）：https://qms.finance/news/qms-leading-the-race-for-post-quantum-security
- QMS Testnet 2, Post-Quantum Security, the Road to Mainnet（2026-12-10）：https://qms.finance/news/testnet-2-post-quantum-security-and-the-road-to-mainnet
- QMS White Paper v1.1（2026-12-04）：https://docs.qms.finance/assets/QMSWhitePaper.pdf
- 第三方非官方参考（仅记录存在，未采用其算法/地址/参数）：`Arafat128/qms-pq-account`（LMS、EntryPoint v0.7、非 QMS 官方规范）
