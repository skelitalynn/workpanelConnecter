# Implementation Plan: WorkPet 个人 WorkPanel 入口

**Branch**: `001-personal-workpanel-entry` | **Date**: 2026-08-14 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `/specs/001-personal-workpanel-entry/spec.md`

## Summary

将 WorkPet 从“静态 pet token + 固定群组 + 自动指定协调 Agent”的单用途入口，演进为使用现有 WorkPanel 个人账号登录的桌面群聊入口。Connector 新增与旧 pet 通道并行的个人会话通道：临时转交登录凭据、保存加密的上游会话、以当前用户身份代理群组/历史/发送/已读操作，并通过统一游标轮询补拉全部有权群组的新消息。WorkPanel 继续是身份、权限和聊天记录的唯一权威来源；WorkPet 负责登录、群聊、Markdown、提及和气泡提醒。

## Technical Context

**Language/Version**: Node.js 18+ ES modules；WorkPet 原生层 Rust 2021 edition；浏览器侧现代 JavaScript

**Primary Dependencies**: Node.js 内置 HTTP、SQLite 与 crypto；Tauri 2；Vite 8；现有 Live2D/Pixi 依赖；Rust `keyring` crate（Windows Credential Manager 后端）；`marked` + `DOMPurify`（Markdown 解析与净化）

**Storage**: 现有 SQLite `data/connector.db`（WAL）保存会话元数据、加密上游 token、同步游标和短期幂等键；Windows 安全凭据库存储本机 Connector 会话 token；WorkPanel 保存完整聊天记录

**Testing**: 现有 Node smoke/gate 脚本、WorkPet UI 单元测试、Connector mock 契约测试、个人会话端到端测试；真实联调优先使用 `8081` 灰度入口，任何 `8080` 正式环境联调必须另行明确授权

**Target Platform**: Linux 云服务器上的单实例 Connector；Windows 10/11 Tauri 桌面客户端；现有 HTTPS nginx 入口

**Project Type**: 单仓库中的 HTTP 中继服务 + 桌面应用

**Performance Goals**: 正常网络下 95% 新消息 5 秒内到达 WorkPet；权限变更最多缓存 60 秒；历史首屏在 3 秒内可交互；首期支持 2–3 名并发试用用户

**Constraints**: 禁止保存或记录密码；正式登录请求必须经受信任本机反向代理标记为 HTTPS；禁止把 WorkPanel 原始 token 下发 WorkPet；会话 7 天；禁止流式输出；Connector 不保存完整聊天历史；默认入口 `8080`；旧 pet token API 在迁移期保持可用；不直接修改云服务器、防火墙或 WorkPanel 生产逻辑

**Scale/Scope**: 第一版覆盖个人登录、授权群组、文字历史、Markdown、多人提及、Agent 最终回复、全群轮询、气泡提醒、已读同步、离线补拉和单设备退出；不覆盖附件、搜索、群管理、系统通知及大规模推送架构

## Constitution Check

*GATE: Phase 0 前检查；Phase 1 设计后复核。*

| Gate | 结论 | 依据 |
|------|------|------|
| 调度边界优先 | PASS | Connector 只承担认证会话、路由、权限代理和同步；聊天 UI 留在 WorkPet，群组/消息/Agent 业务仍归 WorkPanel。 |
| 规格为单一入口 | PASS | 全部设计产物位于 `specs/001-personal-workpanel-entry/`，并链接既有架构文档而非复制实现规则。 |
| 环境语义与默认选择 | PASS | 权威部署文档确认 `8080` 为正式生产、`8081` 为灰度验证；用户明确要求 WorkPet 默认选择 `8080`。选择环境只决定连接目标，不授权部署或修改该环境。 |
| 验证证据随变更交付 | PASS | 计划保留 `npm test`、`npm run test:relay`、`npm run test:workpet`，新增个人会话契约与端到端验证；发布入口不作为自动测试目标。 |
| 所有权清晰 | PASS | 当前阶段只产出设计；后续任务按 Connector、WorkPet 原生桥、WorkPet UI、契约测试分区。 |
| 公共协议/持久化迁移可回滚 | PASS | 新个人会话接口与旧 pet 接口并行；新增独立表，不复用或破坏旧 `sessions/messages` 语义；配置迁移要求备份和启动校验。 |

**Post-design re-check**: PASS。Phase 1 产物保持 WorkPanel 为唯一业务数据源，个人认证没有把 IM 业务下沉至 Connector；不会自动部署或修改 `8080/8081` 任一环境。

## Project Structure

### Documentation (this feature)

```text
specs/001-personal-workpanel-entry/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── personal-session-api.yaml
│   ├── workpanel-adapter.md
│   └── workpet-native-bridge.md
└── tasks.md                     # 由后续 $speckit-tasks 生成
```

### Source Code (repository root)

```text
src/
├── workpanelClient.js           # 保留旧协调入口；共享 HTTP 工具可抽取
└── relay/
    ├── server.js                # 挂载个人会话 API，不写业务规则
    ├── handlers.js              # 保留旧 pet/ops handlers
    ├── authPet.js               # 保留旧 pet token 鉴权
    ├── db.js                    # schema 迁移与个人会话数据访问
    ├── schema.sql               # 旧表兼容
    ├── userAuth.js              # 新个人会话签发、验证、撤销
    ├── userSessions.js          # 上游 token 加密与会话生命周期
    ├── userMessaging.js         # 群组、历史、发送、已读、同步编排
    └── workpanelUserAdapter.js  # 个人身份下的 WorkPanel 语义适配器

apps/workpet/
├── src-tauri/
│   ├── Cargo.toml
│   └── src/main.rs              # 安全凭据读写/删除命令
├── ui/
│   ├── connecterApi.js          # 个人会话 API 客户端
│   ├── sessionStore.js          # 调用原生安全凭据桥
│   ├── chatState.js             # 群组、消息、未读、游标状态
│   ├── markdown.js              # 安全 Markdown 渲染
│   ├── main.js                  # UI 编排和后台轮询
│   ├── index.html
│   └── style.css
└── tests/
    ├── petConfig.test.mjs
    ├── sessionStore.test.mjs
    ├── chatState.test.mjs
    └── markdown.test.mjs

scripts/
├── relay-gate.js                # 旧 API 回归
├── workpet-gate.js              # 桌宠回归
├── personal-session-gate.js     # 新个人登录/权限/会话契约
└── personal-chat-e2e.js         # mock 与获批验证入口端到端
```

**Structure Decision**: 延续现有单仓库和分层。旧 pet 通道不原地改写；个人通道以新模块和新路由并行接入，共享底层 HTTP/数据库工具。WorkPet 原生层只处理操作系统能力，聊天状态和 UI 保持在前端模块。

## Phase 0: Research Decisions

详见 [research.md](research.md)。关键结论：

1. 使用不透明 Connector 设备会话，不把 WorkPanel token 暴露给 WorkPet。
2. 上游 token 使用服务端主密钥进行认证加密；Connector token 只保存哈希。
3. WorkPet token 进入 Windows 安全凭据库，账号密码仅存在于一次登录请求内。
4. 第一版使用 2 秒游标轮询统一同步全部授权群组，不引入 WebSocket/SSE。
5. 权限以 WorkPanel 为准，短缓存上限 60 秒，每个群操作都经过当前身份的上游授权检查。
6. 新路径不写入现有完整消息表，只保存短期幂等映射和同步位置。
7. WorkPanel 未在本仓库确认的历史、已读和运行状态接口不凭空命名；实现开始前做只读能力清点并映射到语义适配器。
8. 新个人会话 API 与旧 pet token API 并行，稳定后再单独决定旧路径下线。

## Phase 1: Design

### Connector

- 在所有旧路由之前增加个人会话路由族，使用独立鉴权结果 `kind=user`，避免旧 pet token 被误认为用户身份。
- 对携带账号密码的登录路由增加传输门禁：正式运行只接受来自 loopback 反向代理且 `X-Forwarded-Proto=https` 的请求；本地测试绕过必须由显式测试配置开启，不能成为生产默认。
- 登录流程按用户选择的端口解析后端，转发一次账号密码；成功后解析当前用户身份，生成随机设备会话 token，数据库只保存 token 哈希和加密上游 token。
- 每次群组列表、群状态、历史、发送和已读操作都使用该会话绑定的上游身份与端口，客户端不得覆盖 sender、环境或用户 ID。
- `POST message` 原样保留正文和 `mentionMemberIds`；Adapter 不再调用旧 `pickSender`、`pickCoordinatorAgent`，也不自动拼接 `@Agent`。
- `/v1/user-sync` 以不透明游标返回跨群事件；首版采用短轮询，服务端聚合上游变更但不永久复制消息正文。
- 上游返回未授权或 token 失效时立即撤销本地会话；权限列表缓存最多 60 秒。
- 启动时验证新环境映射：外部 ID `8080` 必须路由到 `:8080`，`8081` 必须路由到 `:8081`；默认 `8080`。旧 `canary/prod` 键仅供兼容路由使用。

### WorkPet native bridge

- 使用 Rust `keyring` crate 的 Windows Credential Manager 后端，提供保存、读取和删除 Connector 会话 token 的最小命令；关闭无关平台特性，服务名固定，账户键由 Connector origin、端口入口和设备安装标识组成。
- 禁止通过本地 JSON、localStorage、日志或前端调试输出保存 token 和密码。
- 登录表单提交后立即清空密码字段；退出成功或会话失效时删除安全凭据。

### WorkPet UI

- 未登录态先显示端口选择（`8080/8081`，默认 `8080`）和 WorkPanel 账号密码表单。
- 已登录态加载“我的群组”；首次进入显示列表，后续恢复本地保存的最后群组（非敏感偏好可用 localStorage）。
- 当前群历史使用向前游标分页；后台同步不依赖面板是否展开，消息去重以 WorkPanel 消息 ID 为准。
- 输入 `@` 时从当前群成员列表筛选，候选项标注 user/Agent；发送正文和成员 ID，不自动选择 Agent。
- Agent run 只显示处理中/失败/完成；最终正文来自普通群消息，禁止渲染流式 delta。
- Markdown 使用 `marked` 解析并经 `DOMPurify` 净化；禁用原始 HTML，只允许段落、换行、强调、删除线、代码、代码块、引用、列表、标题、分隔线和链接，链接协议仅允许 `http/https`，且只能由用户点击打开。
- 气泡默认显示群名、发送者和最多 72 个字符的摘要；隐私模式只显示未读。自己发送的消息、已提醒事件和历史补页不弹气泡。
- 收起面板继续轮询；桌宠右键菜单提供“退出 WorkPet”，只有该操作才完整退出并停止同步。不开机自启，不发 Windows 通知。

### Compatibility and rollout

1. 先在本地 mock WorkPanel 完成契约与回归测试。
2. 对实际 WorkPanel 做只读接口能力清点，记录已确认的历史、已读、当前用户和 Agent 状态路径。
3. 优先在 `8081` 灰度入口使用专用测试账号完成端到端验收；如需按默认路径对 `8080` 正式入口联调，必须取得用户单独明确授权且仅执行非破坏性请求。
4. 本计划不修改或发布 `8080/8081` 任一 WorkPanel 环境；部署需用户另行明确授权。
5. 旧 pet 路由、配置和数据表保持工作；新版 WorkPet 默认只显示个人登录。

## Interface and Data Artifacts

- Connector 对 WorkPet 的契约：[contracts/personal-session-api.yaml](contracts/personal-session-api.yaml)
- Connector 对 WorkPanel 的语义边界：[contracts/workpanel-adapter.md](contracts/workpanel-adapter.md)
- WorkPet 原生安全凭据桥：[contracts/workpet-native-bridge.md](contracts/workpet-native-bridge.md)
- 数据实体和状态迁移：[data-model.md](data-model.md)
- 可执行验收路径：[quickstart.md](quickstart.md)

## Risks and Mitigations

| Risk | Mitigation |
|------|------------|
| WorkPanel 缺少完整历史或已读接口 | 实施前只读清点；缺失能力单独形成 WorkPanel 变更，不在 Connector 中伪造业务状态。 |
| 旧环境命名把请求路由到错误端口 | 新 API 使用端口号作为规范 ID；启动断言实际 base URL 端口；端到端测试回显选中的入口 ID。 |
| 上游 token 泄漏 | 认证加密落库、密钥仅来自运行环境、响应和日志统一脱敏、WorkPet 只持有 Connector token。 |
| 轮询造成重复提醒 | 不透明同步游标 + WorkPanel 消息 ID 去重 + 独立的最后提醒位置。 |
| 网络失败导致重复发送 | 客户端消息 ID 作为幂等键，服务端保留短期发送映射。 |
| 权限缓存导致短暂越权 | 缓存最多 60 秒，写操作和明确权限错误不使用陈旧成功结果。 |
| 新旧会话表语义冲突 | 新建 `user_sessions`，不改旧 `sessions` pet 语义；鉴权类型严格分流。 |
| CORS 或代理错误阻断登录 | 保持现有白名单 Origin 和 OPTIONS 处理；契约测试覆盖带 Authorization 的错误响应头。 |

## Complexity Tracking

无 Constitution 违规需要豁免。新增个人会话模块和数据表是为了隔离旧 pet 身份，属于现有认证/会话边界内的必要演进，不新增服务或消息存储副本。
