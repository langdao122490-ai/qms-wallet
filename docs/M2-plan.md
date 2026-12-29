# QMS Wallet — M2 加固与可发布（计划）

> 状态：**工程项已实施**，结果、测试与遗留项见 [`m2-report.md`](./m2-report.md)。真实网络上的替换/取消与商店实际提交仍待完成；M1 交付与验收见 [`m1-report.md`](./m1-report.md)。

## 目标

在 M1 EOA 钱包基础上补齐发布必需的安全/可用性功能，产出可提交 Chrome Web Store 的 zip、隐私政策和商店素材清单。不改变密钥边界：私钥/完整助记词仍只在后台内存中。

## 工作包

### WP1 交易替换 / 取消（同 nonce 提价）
- `tx-service` 增加 `buildReplacement(original, mode: 'speedup'|'cancel', fees)`：
  - 同 chainId/from/nonce；取消 = 向自己转 0、data `0x`；加速 = 原 to/value/data（或用户重新确认）。
  - 最低费用：`newMaxFee >= ceil(oldMaxFee × 1.10)` 且 `newPriority >= ceil(oldPriority × 1.10)`（按链上实际采用的旧费用）；同时满足当前 `>= nextBase + priority`。
  - 必须重新 `eth_estimateGas`（取消固定 21000 也走 +20%）与余额检查（不重复计入被替换交易的预留）。
  - 新区块广播失败 `replacement underpriced` → 明确提示继续提价；广播成功后将旧记录标 `replaced`/`cancelled`，`replacedBy` 指向新 hash。
- 活动列表对 pending/included 交易提供“加速 / 取消”按钮（仅钱包自己发出的 source=wallet/dapp 记录）。
- 测试：单测覆盖最低提价边界、预留不重复计算、替换状态迁移；mock E2E 补一条替换/取消流程。

### WP2 自定义 RPC、dRPC key 与网络管理
- 设置页新增每链 RPC 覆盖：URL 校验（仅 https；localhost 开发可 http）、保存前 `eth_chainId` 校验、可选 `chrome.permissions.request` 动态申请该 origin 的 host 权限（仅在 popup 用户手势内调用）。
- dRPC key：仅作为用户输入的 URL/查询参数保存在本地设置，不写入日志/构建产物；UI 明确显示“请求将发往该自定义端点”。
- 历史 API 覆盖：Blockscout 基础 URL 可配置；Etherscan V2 key 已有。
- 还原默认 RPC；RPC 失败时的错误提示区分“不可达/超时/链 ID 不符/限流”。
- 测试：URL 校验、chainId 不符拒绝、权限被拒后不启用、host 权限仍不出现 `<all_urls>`；Playwright mock 覆盖自定义 RPC 切换（可用本地 mock 服务器）。

### WP3 隐私模式
- 开启后：首页余额默认隐藏为 `••••`，点击临时显示 15 秒；金额/活动列表数额同样遮罩；地址可复制；不改变链上行为或存储。
- 设置持久化；不收集任何遥测。测试：遮罩状态切换与持久化。

### WP4 多语言与文案
- 审查中英文全部新增 key（替换/取消、自定义 RPC、隐私模式）；i18n 单测继续强制 key 对齐与占位符一致。
- 错误码补齐翻译；无未翻译的原始 RPC 报错直出（保留技术详情折叠）。

### WP5 打包与商店材料
- `npm run package`：执行 typecheck/test/build/audit 后生成 `artifacts/qms-wallet-<version>.zip`，zip 根目录直接是 `manifest.json`（不是再套一层目录）；记录 SHA-256。
- 定稿 `docs/privacy-policy.md`（补发布者联系信息、数据保留/删除说明、第三方 RPC/浏览器 API 列表）。
- 商店素材清单：
  - 图标 128×128（已有本地生成器）；
  - 截图 1280×800 或 640×400 至少 1 张、最多 5 张（用扩展真实截图制作，不伪造功能）；
  - 简短描述（≤132 字符）、详细描述、单一用途声明；
  - 权限理由：storage/alarms/clipboardWrite、4 个 HTTPS host、content script 站点访问；
  - 隐私实践表单：不收集用户数据；远程代码“否”；
  - 测试说明（审核人员如何创建钱包、领水龙头、切 Sepolia、连 dApp）。
- 测试：对 zip 解压后重新加载扩展跑一次 mock E2E；确认 zip 内不含 `.secrets`、`.env`、source map、测试助记词/私钥；`npm audit` 0。

### WP6 安全复查
- 依赖审计（`npm audit --registry=https://registry.npmjs.org`）；保持 overrides 处理构建工具链漏洞。
- 权限/CSP/无远程代码/秘密不落日志的静态审计复跑；grep `console.log`、`mnemonic`、`privateKey` 检查输出路径。
- 增加一条单测/脚本断言 `dist` 与 store zip 中不包含测试助记词与 M0 探针私钥模式。
- 已知限制/won't fix 写入 README。

## M2 完成标准

- [ ] 替换/取消在 mock E2E 与 QMS 测试网上各验证一次（取消或加速任一）。
- [ ] 自定义 RPC 用户手势授权流程可用；dRPC key 不落日志；host 权限审计仍通过。
- [ ] 隐私模式与新增文案中英文完成；单测 key 对齐通过。
- [ ] `artifacts/qms-wallet-0.1.x.zip` 生成并校验 SHA-256；解压可加载、mock E2E 通过。
- [ ] 隐私政策、商店文案、素材清单文件齐备，无占位符（除实际提交时才有的账号信息）。
- [ ] 全部单测、mock E2E、audit、npm audit 复跑通过；M1 的 QMS/Sepolia 真实记录仍可复现。
- [ ] 报告改动、测试结果、自测步骤与已知限制。
