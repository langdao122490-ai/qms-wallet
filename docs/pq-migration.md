# QMS Wallet — 后量子（PQ）验签迁移说明（M4，接口阶段）

日期：2026-12-29（UTC）  
状态：**仅接口 + 占位 + 迁移说明。未实现任何 PQ 算法，未部署任何 PQ verifier，未启用任何 PQ 路径。**

## 1. 官方已确认 / 未公布（截至 2026-12-29 核对）

### 已由 QMS 官方公开

- 当前 QMS Testnet（Testnet 2 / QMS v1）执行层交易仍使用标准 secp256k1/ECDSA；账户级 PQ 选项**不在当前版本**。[EVM Compatibility](https://docs.qms.finance/for-developers/evm-compatibility/)
- 路线方向：PQ 账户将以 **ERC-4337 智能账户**形式提供，要求每笔操作带 PQ 签名，**预计 2027 Q1** 推出；原生 PQ 交易签名与让验签更便宜的预编译也在路线图上。[The Race for Post-Quantum Blockchain Security（2026-12-15）](https://qms.finance/news/qms-leading-the-race-for-post-quantum-security)
- 智能账户方案仍在设计：官方正在评估候选签名方案在签名/合约验证成本、HSM/KMS 兼容性等方面的表现；未来可能有验证预编译。[QMS Testnet 2, Post-Quantum Security, the Road to Mainnet（2026-12-10）](https://qms.finance/news/testnet-2-post-quantum-security-and-the-road-to-mainnet)
- 白皮书 v1.1（2026-12-04）：执行层仍为 ECDSA；PQ 账户通过智能账户逐账户选择升级；PQ 验签预编译是方向而非已部署功能；非升级账户在 Q-Day 前会被冻结，只有**有助记词种子**的账户能通过“知道种子”的 PQ 安全 ZK 证明恢复；裸私钥账户无法走该恢复路径。[QMS White Paper v1.1](https://docs.qms.finance/assets/QMSWhitePaper.pdf)
- 最终性层使用 **ML-DSA-44 + Ed25519** 混合签名（Testnet 2 已上线）；这是**最终性层**事实，**不是**账户级验签方案，不得直接拿来做 `IPQVerifier` 实现。

### 官方尚未公布（必须作为开放问题）

1. 账户级 PQ 签名算法与参数集（官方原文只提“评估候选方案/ML-DSA 等”，没有最终选定；不得把 ML-DSA、LMS、SLH-DSA、Falcon、SPHINCS+ 等任何具体算法写死为 QMS 方案）。
2. 公钥/签名编码、域分离、哈希、密钥派生/轮换规则。
3. 是否存在 PQ 验签预编译、其地址、输入输出布局、gas 定价；若没有，纯 Solidity verifier 的 gas 成本。
4. ERC-4337 EntryPoint 版本是否保持 v0.8、账户/工厂/ Paymaster 是否需要升级，以及新的正式部署地址。
5. 迁移窗口、冻结机制细节、ZK 种子恢复的电路/证明系统/链上验证接口、哪些派生路径被覆盖。
6. 主网链 ID 与 RPC/浏览器地址（目标 2027 Q1–Q2，未公布）。
7. 第三方仓库/个人项目出现的“QMS PQ Wallet / LMS”等实现**不是 QMS 官方规范**，不得据此写入算法、地址或参数。

## 2. 本阶段已交付的接口与占位

### 2.1 Solidity（`packages/contracts/src/m4/`）

- `IPQVerifier.sol`
  - `IPQVerifier is ISignatureVerifier`：复用 ERC-4337 验证结果语义（`validate(userOpHash, signature, verifierData)` 返回 0=有效 / 1=无效；`verifierData` 作为不透明公钥字节，`signature` 为不透明签名字节）。
  - `schemeId()`：不透明 `bytes32`，由 QMS 公布方案后分配；当前无任何具体值。
  - `verify(bytes32 digest, bytes publicKey, bytes signature) returns (bool)`：算法无关。
  - `PQVerifierBase` 抽象基类：仅把 `verify` 适配到 `validate`，不实现算法。
- `PQVerifierRegistry.sol`
  - `registerVerifier(bytes32 schemeId, address verifier)` / `removeVerifier` / `verifierOf` / `isRegistered`；owner 控制；`schemeId == 0` 保留为未注册；注册时 `staticcall schemeId()` 拒绝 EOA/占位 stub/无效合约。
  - 部署后为空，不启用任何 PQ 验签；本阶段**未部署**到 QMS Testnet（等待官方方案后再决定治理与部署）。
- `PQVerifierStub.sol`
  - 仅占位：所有入口 `revert PQ_NOT_CONFIGURED()`；**不得**注册为有效 verifier，也不得描述为“已支持 PQ”。

编译产物：`packages/contracts/artifacts/m4/`（`npm run m4:compile`，solc-js 0.8.39）。

### 2.2 TypeScript SDK 费用钩子（`packages/sdk/src/pq-cost.ts`）

- `estimatePQVerificationOverhead({ signatureBytes, publicKeyBytes, calldataGasPerByte, verificationGas, otherUserOpGas? })`
  - 所有数值由调用方显式传入（来自未来 QMS 公布方案与实测），代码中**没有任何算法默认值**；计算：
    - `calldataGas = (signatureBytes + publicKeyBytes) × calldataGasPerByte`
    - `totalAdditionalGas = calldataGas + verificationGas + otherUserOpGas`
  - 用途：未来把“大签名 calldata + 验签 gas”纳入 UserOp 的 gas 估算、Paymaster 每 op 上限和费用展示。
  - 单测使用任意合成数字（例如 4096/2048 字节等），仅为验证数学公式，**不代表任何真实 PQ 算法或 QMS 参数**。
- `getPublishedPQScheme()`：当前总是抛错 `awaiting-qms-specification`，防止上层在无官方规范时误接。
- Smart 页显示状态提示：“接口已就绪；在 QMS 公布账户级方案前不会启用任何 PQ 算法。”

### 2.3 占位测试（`test/unit/pq.test.ts`）

- 费用公式 + 非法输入拒绝 + `getPublishedPQScheme()` 必须抛错；
- 扫描 `src/m4/*.sol` 确认无算法名、无硬编码预编译地址（含 `0x100`）；
- 确认 stub ABI 含 `PQ_NOT_CONFIGURED` 与 `schemeId/verify/validate`；registry ABI 含注册/查询函数；artifacts `index.json` 状态为 interface-only。

## 3. QMS 公布方案后的接入步骤（Runbook）

> 原则：先核对官方来源并固化测试向量，再写代码；任何未在官方文档/公告中出现的参数不得进入实现、测试或部署脚本。

1. **来源确认与记录**
   - 在 `docs/qms-findings.md` 增加“官方来源”条目（URL、发布日期、摘录）。
   - 确认方案是否正式（QMS 官方文档/博客/规范仓库），排除第三方实验/个人项目。
2. **参数清单冻结**
   - 算法与参数集、公钥/签名编码、哈希/域分离、是否混合签名、方案 ID 规则、密钥生成/派生/轮换、验签位置（预编译地址+gas 或 Solidity verifier）、EntryPoint/账户接口变化。
   - 在 `packages/sdk/src/pq-cost.ts` 仅填入官方/实测值，并写清来源注释；保留“无默认值”原则，未配置时继续抛错。
3. **Verifier 实现与测试向量**
   - 仅当官方给出算法后新增 `concrete/<Scheme>Verifier.sol` 实现 `IPQVerifier`；若使用预编译，先实测地址/输入输出/gas（参考 M0 对 `0x100` P-256 的实测方法），不得根据其他链文档假设。
   - 测试：官方测试向量、边界/非法编码、域分离、gas 基准（EIP-4337 验证阶段 gas 规则）；Foundry 不可用时应先安装并运行，不得跳过失败测试。
4. **部署与注册**
   - 在 QMS Testnet 部署 verifier（若需要）并由 registry owner 注册 `schemeId`；记录 `docs/m4-deployment.json`（不含任何私钥/API key）。
   - 若官方更换 EntryPoint/工厂/ Paymaster 地址，更新 `src/shared/m3.ts`（或新适配层），不得沿用旧地址假设。
5. **账户与钱包升级路径**
   - 现有 ECDSA/Passkey 智能账户与 7702 升级账户如何追加 PQ verifier（混合 ECDSA+PQ 或纯 PQ 模式）：优先由官方/审计过的实现定义；本仓库只预留 `ISignatureVerifier`/`IPQVerifier` 抽象，不擅自设计未经审计的迁移合约。
   - 钱包端：新增 PQ Passkey/助记词派生策略、UserOp 签名与 calldata 大小处理、费用估算调用 `estimatePQVerificationOverhead`、Paymaster 成本上限调整、UI 明确显示当前签名类型与迁移状态。
   - 大规模 UserOp（大签名 calldata）可能触及 EntryPoint/Paymaster gas 限制；必须以 QMS 实测为准。
6. **迁移与冻结告知**
   - 仅助记词种子账户（`m/44'/60'/0'/0/{index}`）具备未来 ZK 种子恢复前提；裸私钥导入不支持（本钱包从 M1 起即不提供裸私钥主路径）。继续在 UI/文档中强调。
   - 迁移窗口、冻结时间与 ZK 恢复流程以 QMS 官方为准；本仓库不写死任何日期或主网链 ID。
7. **回归与发布**
   - 复跑 `npm run typecheck`、`npm test`、`npm run audit`、mock E2E、QMS/Sepolia live E2E；重新打包并记录 SHA-256；更新 M4/M5 报告。

## 4. 接入完成判定（Definition of Done）

- [ ] 仅引用 QMS 官方公布并已归档的方案来源；
- [ ] `schemeId`、算法参数、预编译地址（如有）均有来源与实测记录；
- [ ] 具体 verifier 通过官方测试向量、异常路径与 QMS 实测 gas 基准（含验证阶段限制）；
- [ ] `estimatePQVerificationOverhead` 使用真实参数并接入 UserOp/Paymaster 费用估算；
- [ ] 智能账户/7702/ERC-1271 路径均验证 PQ 或混合签名，迁移 UI/文档完成；
- [ ] 安全审计完成前明确标注“未审计/测试网”，不声称“抗量子”生产可用；
- [ ] 所有测试（含真实网络 E2E）通过，发布包与报告更新。

## 5. 当前禁止事项（M4 接口阶段）

- 禁止把任何算法名（ML-DSA/Dilithium、LMS、SLH-DSA/SPHINCS+、Falcon 等）写成 QMS 账户级已选方案或写入 verifier 名称/参数。
- 禁止硬编码任何预编译地址/方案 ID/公钥或签名长度/gas 常数作为 QMS 参数。
- 禁止把 `PQVerifierStub` 注册为有效 verifier 或对用户展示“PQ 已启用”。
- 禁止把最终性层 ML-DSA-44+Ed25519 直接等同于账户级 PQ 方案。
- 禁止依据第三方非官方仓库（如个人 LMS 实现）推断 QMS 官方规范。
