# WorkPanelConnecter Constitution

## Core Principles

### I. 调度边界优先

WorkPanelConnecter 只承担调度中继与运维 CLI，不承载业务逻辑；WorkPet 是同仓的独立桌面 UI。任何功能规格必须明确属于 Connecter、WorkPet 或 WorkPanel，且不得把业务 IM、群管理或 Agent 运行时下沉到 Connecter。既有边界以 `docs/scheduling-boundaries.md` 和 `docs/architecture.md` 为准。

### II. 规格是后续功能的单一入口

所有新的中大型功能必须在 `specs/<NNN-feature>/` 中依次形成 `spec.md`、`plan.md` 和 `tasks.md`，实现与验收必须能够追溯到这些产物。`docs/` 中已有的架构、设计、决策和验收记录继续保留为基线资料；新规格应链接引用它们，不得复制出第二份相互漂移的规则。小型缺陷修复可以跳过完整规格，但必须写清预期行为并提供回归验证。

### III. Canary 默认与生产保护（不可协商）

开发、自动化验证和 WorkPet 默认只能指向 canary；不得默认连接、发布或 promote 到 prod。任何生产访问、部署或路由变更都必须由用户明确授权，并在执行前确认目标环境。密钥、token、会话和本地数据库不得提交到版本库；示例配置只能包含无效占位值。

### IV. 验证证据随变更交付

每个实现任务必须定义与风险相称的验证。根级行为至少运行 `npm test`；中继改动运行 `npm run test:relay`，WorkPet 改动运行 `npm run test:workpet`，canary 联调仅在后端可用且用户授权的范围内运行 `npm run test:canary`。不能运行的门禁必须在交接中说明原因、未验证范围和建议命令，不得用“代码看起来正确”代替证据。

### V. 多 Agent 可并行但所有权必须清晰

任务拆分应优先形成可独立验证的纵向切片。每个 Agent 必须声明负责的文件或模块，避免同时修改同一文件；开始前检查工作树，保留其他 Agent 和用户已有的修改。交接必须包含完成内容、修改文件、验证结果、剩余风险和下一步。集成 Agent 负责审查跨任务契约、运行最终门禁并解决冲突，不得通过覆盖他人修改来“解决”冲突。

## Technical and Operational Constraints

- 根项目使用 Node.js 18+ 与 ES modules；桌面应用位于 `apps/workpet`，使用 Tauri。
- Connecter 开发端口为 9080；生产入口由 nginx 暴露在 80，Connecter 不自行实现进程内 TLS@80。
- 默认环境是 canary；prod 必须由显式配置和更强鉴权共同开启。
- SQLite 数据保存在 `data/connector.db` 并使用 WAL；消息写入、投递与重试必须保持幂等。
- 公共协议、持久化结构或部署边界发生变化时，规格必须包含兼容性、迁移和回滚方案。

## Development Workflow and Quality Gates

中大型功能采用 `$speckit-specify` → 可选 `$speckit-clarify` → `$speckit-plan` → `$speckit-tasks` → `$speckit-analyze` → `$speckit-implement` → `$speckit-converge`。规划阶段必须读取相关现有文档与代码，列明非目标、失败模式和验收标准。任务只有在实现、验证和文档同步均完成后才能标记完成。跨 Agent 并行前，应先冻结共享接口与文件所有权；并行结束后，由单一集成任务统一核验规格、代码和测试是否一致。

## Governance

本 Constitution 约束所有后续 Spec Kit 规格和 Agent 实现。与历史文档冲突时不得静默选择：应指出冲突，由用户确认后同时更新权威文档与本文件。原则变更必须记录原因和迁移影响：新增或实质改变规则提升 MINOR 版本，不兼容的治理变更提升 MAJOR，措辞澄清提升 PATCH。每次 `$speckit-plan` 和最终审查都必须执行 Constitution Check。

**Version**: 1.0.0 | **Ratified**: 2026-08-14 | **Last Amended**: 2026-08-14
