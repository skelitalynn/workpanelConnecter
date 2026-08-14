---

description: "WorkPet 个人 WorkPanel 入口的依赖排序实施任务"
---

# Tasks: WorkPet 个人 WorkPanel 入口

**Input**: Design documents from `/specs/001-personal-workpanel-entry/`

**Prerequisites**: [plan.md](plan.md), [spec.md](spec.md), [research.md](research.md), [data-model.md](data-model.md), [contracts/](contracts/), [quickstart.md](quickstart.md)

**Tests**: 本功能的规格与计划明确要求身份、权限、幂等、断线恢复和旧链路回归证据，因此各用户故事均包含测试任务，并置于实现任务之前。

**Organization**: 任务按用户故事组织；先完成共同基础，再依次交付个人登录、完整聊天、提及 Agent、后台提醒和安全会话生命周期。

## Format: `[ID] [P?] [Story] Description`

- **[P]**: 可在不同文件上并行进行，且不依赖同阶段未完成任务
- **[Story]**: 对应 `spec.md` 的用户故事
- 每项任务均包含明确文件路径

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: 准备测试入口、依赖与兼容配置，不改变现有运行时行为。

- [x] T001 在 `package.json` 中新增 `test:personal-session` 和 `test:personal-chat` 脚本占位，并保持所有现有 scripts 不变
- [x] T002 [P] 在 `scripts/fixtures/personal-workpanel/README.md` 定义 mock WorkPanel 的用户、群组、成员、消息、权限撤销和多 Agent 固定测试数据
- [x] T003 [P] 在 `apps/workpet/tests/fixtures/personal-session.json` 创建不含真实秘密的 WorkPet 登录、群组和同步测试夹具
- [x] T004 [P] 在 `config/relay.example.json` 增加 `8080/8081` 个人入口示例映射、默认 `8080` 和会话配置占位，同时保留旧 `canary/prod` 与 pets 配置
- [x] T005 在 `specs/001-personal-workpanel-entry/quickstart.md` 增加实现过程中每个门禁的证据记录位置和禁止写入真实 token/password 的说明

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: 建立所有用户故事共同依赖的真实 WorkPanel 能力映射、迁移框架、加密、错误边界和 mock 服务。

**⚠️ CRITICAL**: T007–T014 完成前不得开始用户故事实现。T006 未完成时可以基于 mock 开发外部契约和 WorkPet UI，但 T021、T034、T055 的真实 Adapter 映射及 T076 的 `8080` 联调必须等待 T006；任何阶段都不得猜测 WorkPanel 历史、已读、同步或 run 路径。

- [x] T006 对目标 WorkPanel 源码执行只读能力清点，并在 `specs/001-personal-workpanel-entry/contracts/workpanel-adapter.md` 填完 current-user、history、read、incremental-events、run-status 的真实映射与证据
- [x] T007 在 `src/relay/db.js` 增加版本化 SQLite migration runner，确保旧数据库可增量升级且未知迁移失败时拒绝启动
- [x] T008 在 `src/relay/migrations/001-personal-sessions.sql` 创建 `workpanel_users`、`user_sessions`、`session_group_cursors`、`message_dedup` 表及索引，不修改旧表语义
- [x] T009 [P] 在 `src/relay/sessionCrypto.js` 实现上游 token 的认证加密/解密、主密钥验证和敏感值零回显错误
- [x] T010 [P] 在 `src/relay/errors.js` 定义个人 API 错误码、HTTP 映射和统一脱敏序列化规则，并在 `src/relay/transportGuard.js` 实现仅信任 loopback 反向代理 `X-Forwarded-Proto=https` 的正式登录传输门禁
- [x] T011 在 `src/workpanelHttp.js` 抽取可注入 token、超时和 JSON 解析的共享 HTTP 客户端，并让 `src/workpanelClient.js` 继续通过它保持旧行为
- [x] T012 在 `src/relay/workpanelUserAdapter.js` 建立 `login/listAuthorizedGroups/getAuthorizedGroup/listMessages/sendMessage/markRead/syncEvents/getAgentRun` 语义接口和未映射能力的安全失败
- [x] T013 在 `scripts/fixtures/personal-workpanel/server.js` 实现由 T002 固定数据驱动的 mock WorkPanel，并支持登录、权限变化、历史分页、已读、幂等发送和离散 Agent 状态
- [x] T014 在 `scripts/personal-foundation-gate.js` 验证迁移可重复执行、旧表数据不变、环境映射精确、加密数据不可见、错误脱敏、正式登录拒绝非 HTTPS 标记及不信任非 loopback 伪造代理头

**Checkpoint**: mock、迁移、加密和真实接口映射已就绪；所有用户故事可基于稳定适配器开发。

---

## Phase 3: User Story 1 - 使用个人账号进入已有群聊 (Priority: P1) 🎯 MVP

**Goal**: 用户选择 `8080/8081`，使用现有 WorkPanel 账号登录，只看到本人有权限的群组，并以个人身份建立可恢复的设备会话。

**Independent Test**: 两个权限不同的 mock 用户分别登录；验证环境、本人身份、群组列表、越权拒绝、重启恢复及切换环境重新登录。

### Tests for User Story 1

- [x] T015 [P] [US1] 在 `scripts/personal-session-gate.js` 编写 HTTPS 传输门禁、登录、错误密码、默认 `8080`、显式 `8081`、环境不可篡改和群组权限契约测试
- [x] T016 [P] [US1] 在 `scripts/personal-session-unit.js` 编写 7 天到期、token 哈希、上游 token 加密、Connector 重启恢复和无共享账号回退的单元测试
- [x] T017 [P] [US1] 在 `apps/workpet/tests/sessionStore.test.mjs` 编写安全凭据成功、未找到、存储失败回滚和退出删除测试
- [x] T018 [P] [US1] 在 `apps/workpet/tests/chatState.test.mjs` 编写首次群列表、恢复上次群组和失权后清除上次群组的状态测试

### Implementation for User Story 1

- [x] T019 [US1] 在 `src/relay/userSessions.js` 实现用户 upsert、随机设备会话签发、哈希查找、上游 token 加解密、7 天到期及重启恢复
- [x] T020 [US1] 在 `src/relay/userAuth.js` 实现独立 `kind=user` Bearer 鉴权、会话状态检查和上游失效撤销，不接受旧 pet/ops token 进入个人路由
- [x] T021 [US1] 在 `src/relay/workpanelUserAdapter.js` 按 T006 映射实现个人登录、当前用户解析、授权群列表和群详情，删除任何共享 root 回退
- [x] T022 [US1] 在 `src/relay/userHandlers.js` 实现环境列表、登录、当前用户和授权群组 handlers，并确保客户端不能提交 sender/user 覆盖项
- [x] T023 [US1] 在 `src/relay/server.js` 按 `contracts/personal-session-api.yaml` 挂载 `/v1/user-environments`、`/v1/user-sessions`、`/v1/user-me`、`/v1/user-groups` 和群详情路由
- [x] T024 [US1] 在 `apps/workpet/src-tauri/src/main.rs` 实现 `save/load/delete_session_credential` Windows 安全凭据命令并移除 token 进入普通配置的路径
- [x] T025 [US1] 在 `apps/workpet/src-tauri/Cargo.toml` 添加 Rust `keyring` crate，仅启用 Windows Credential Manager 所需特性，并记录依赖版本与许可证审计结果
- [x] T026 [P] [US1] 在 `apps/workpet/ui/sessionStore.js` 封装原生凭据命令、设备 ID、登录恢复和失败清理
- [x] T027 [P] [US1] 在 `apps/workpet/ui/connecterApi.js` 增加个人环境、登录、当前用户、群列表和群详情调用，保留旧 client 供回归测试
- [x] T028 [US1] 在 `apps/workpet/ui/index.html` 和 `apps/workpet/ui/style.css` 增加端口选择、账号密码、错误状态、“我的群组”和当前账号界面
- [x] T029 [US1] 在 `apps/workpet/ui/main.js` 接入登录恢复、默认 `8080`、群组选择、上次群组恢复、切换环境先退出及密码字段立即清空
- [x] T030 [US1] 在 `scripts/personal-session-gate.js` 完成 US1 端到端断言并将脚本接入 `package.json` 的 `test:personal-session`

**Checkpoint**: 不依赖旧 pet token，用户可用本人账号登录并只进入已有权限群组；这是最小可演示 MVP。

---

## Phase 4: User Story 2 - 在 WorkPet 中完成文字群聊 (Priority: P1)

**Goal**: 用户在 WorkPet 内分页查看 WorkPanel 完整文字历史、发送本人消息、渲染安全 Markdown，并在网络失败时保留内容手动重试。

**Independent Test**: 打开有长历史的群组，向上加载多页并发送文字/Markdown；从 WorkPanel 侧确认发送者、顺序和正文一致，重复重试只产生一条消息。

### Tests for User Story 2

- [x] T031 [P] [US2] 在 `scripts/personal-chat-gate.js` 编写历史向前分页、顺序、本人 sender、幂等重试、冲突键、越权发送和上游失败测试
- [x] T032 [P] [US2] 在 `apps/workpet/tests/chatState.test.mjs` 增加历史分页合并、消息 ID 去重、离线失败、草稿保留和手动重试测试
- [x] T033 [P] [US2] 在 `apps/workpet/tests/markdown.test.mjs` 编写 Markdown、代码块、72 字符气泡摘要、链接点击、禁用原始 HTML、拒绝非 http/https URL 及事件属性净化测试

### Implementation for User Story 2

- [x] T034 [US2] 在 `src/relay/workpanelUserAdapter.js` 按 T006 映射实现个人身份下的历史分页和发送，sender 只能解析为当前登录用户的群成员
- [x] T035 [US2] 在 `src/relay/userMessaging.js` 实现群权限复核、历史 read-through、`clientMessageId` 幂等映射、正文摘要冲突检查和 7 天清理
- [x] T036 [US2] 在 `src/relay/userHandlers.js` 实现群消息分页和发送 handlers，统一返回权威 message ID、run IDs 与明确失败状态
- [x] T037 [US2] 在 `src/relay/server.js` 挂载 `GET/POST /v1/user-groups/{groupId}/messages` 并限制正文、提及数组和分页参数大小
- [x] T038 [P] [US2] 在 `apps/workpet/ui/markdown.js` 使用 `marked` + `DOMPurify` 实现既定标签白名单、禁用原始 HTML、仅允许 http/https 链接及用户主动外链处理，并在 `apps/workpet/package.json` 固定依赖版本
- [x] T039 [P] [US2] 在 `apps/workpet/ui/chatState.js` 实现按群消息状态、向前分页、ID 去重、草稿与失败重试模型
- [x] T040 [US2] 在 `apps/workpet/ui/connecterApi.js` 增加历史分页和个人消息发送调用，并始终复用同一失败消息的 `clientMessageId`
- [x] T041 [US2] 在 `apps/workpet/ui/index.html`、`apps/workpet/ui/style.css` 和 `apps/workpet/ui/main.js` 替换单一对话框为群历史、加载更多、Markdown 消息和失败重试 UI
- [x] T042 [US2] 在 `scripts/personal-chat-gate.js` 完成 US2 端到端断言并接入 `package.json` 的 `test:personal-chat`

**Checkpoint**: WorkPet 可独立完成已有群组的完整文字查看和发送，不需要打开 WorkPanel。

---

## Phase 5: User Story 3 - 在群聊中提及成员和 Agent (Priority: P1)

**Goal**: 输入 `@` 可选择当前群普通用户或 Agent；只有显式提及 Agent 才执行，支持多个 Agent，且永不展示流式片段。

**Independent Test**: 分别发送无提及、`@用户`、`@单 Agent`、`@多 Agent` 消息；验证正文与 member IDs 不被改写，普通用户不触发 run，多 Agent 独立返回最终结果。

### Tests for User Story 3

- [x] T043 [P] [US3] 在 `scripts/personal-mentions-gate.js` 编写成员类型、失效成员、重名成员、普通用户提及、单/多 Agent 和部分失败契约测试
- [x] T044 [P] [US3] 在 `apps/workpet/tests/mentions.test.mjs` 编写 `@` 候选过滤、键盘选择、多提及、删除提及和正文序列化测试
- [x] T045 [P] [US3] 在 `scripts/no-stream-gate.js` 编写拒绝 delta/chunk/token 事件并只接受 processing/completed/failed 与最终群消息的测试

### Implementation for User Story 3

- [x] T046 [US3] 在 `src/relay/userMessaging.js` 校验 mention IDs 均属于当前群活跃成员，原样转发正文与成员 ID，不自动添加协调 Agent
- [x] T047 [US3] 在 `src/relay/workpanelUserAdapter.js` 实现多个 Agent run ID 的规范化和离散状态读取，过滤所有流式片段字段
- [x] T048 [US3] 在 `src/relay/userHandlers.js` 和 `src/relay/server.js` 挂载 `/v1/user-agent-runs/{runId}` 并按群权限限制查询
- [x] T049 [P] [US3] 在 `apps/workpet/ui/mentions.js` 实现带 user/Agent 标识的成员候选、多人选择和稳定 member ID 序列化
- [x] T050 [US3] 在 `apps/workpet/ui/index.html`、`apps/workpet/ui/style.css` 和 `apps/workpet/ui/main.js` 接入 mention picker、多个 Agent 独立处理/失败状态和最终消息展示
- [x] T051 [US3] 在 `scripts/personal-mentions-gate.js` 汇总 US3 端到端断言，并将无流式门禁加入 `package.json` 的 `test:personal-chat`

**Checkpoint**: WorkPet 与 WorkPanel 群聊的真实 `@Agent` 语义一致，旧自动协调 Agent 行为不进入个人通道。

---

## Phase 6: User Story 4 - 后台接收消息与气泡提醒 (Priority: P2)

**Goal**: WorkPet 运行期间监听全部授权群组，收起聊天框仍通过气泡和角标提醒，并与 WorkPanel 同步已读和断线期间遗漏消息。

**Independent Test**: 收起聊天框，从多个群发消息，断网后恢复并在另一设备读消息；验证气泡内容、隐私模式、去重、群跳转和已读一致。

### Tests for User Story 4

- [x] T052 [P] [US4] 在 `scripts/personal-sync-gate.js` 编写跨群游标、消息补拉、权限变化、已读同步、自己消息不提醒和重复事件去重测试
- [x] T053 [P] [US4] 在 `apps/workpet/tests/notifications.test.mjs` 编写默认气泡及 72 字符截断、隐私气泡、角标、点击群跳转、右键退出、历史补页不提醒和面板收起继续轮询测试
- [x] T054 [P] [US4] 在 `apps/workpet/tests/chatState.test.mjs` 增加断线重连、游标提交、最后提醒位置和多设备已读合并测试

### Implementation for User Story 4

- [x] T055 [US4] 在 `src/relay/workpanelUserAdapter.js` 按 T006 映射实现跨群增量事件和已读写入；无跨群上游能力时按授权群合成不透明游标
- [x] T056 [US4] 在 `src/relay/userMessaging.js` 实现 `session_group_cursors` 持久化、权限 60 秒缓存上限、消息/未读/已读/run/权限事件规范化和去重
- [x] T057 [US4] 在 `src/relay/userHandlers.js` 和 `src/relay/server.js` 实现 `/v1/user-sync` 与 `/v1/user-groups/{groupId}/read`
- [x] T058 [US4] 在 `apps/workpet/ui/chatState.js` 实现全部群组状态、未读计数、已读提交、断线补拉和不重复提醒规则
- [x] T059 [US4] 在 `apps/workpet/ui/connecterApi.js` 增加跨群同步和已读调用，并把 401 转换为统一重新登录事件
- [x] T060 [US4] 在 `apps/workpet/ui/main.js` 将轮询生命周期提升到应用运行期，聊天面板收起后继续同步，并接入桌宠右键菜单“退出 WorkPet”作为唯一完整退出动作
- [x] T061 [US4] 在 `apps/workpet/ui/index.html`、`apps/workpet/ui/style.css` 和 `apps/workpet/ui/main.js` 实现群名/发送者/最多 72 字符摘要气泡、隐私模式、未读角标和点击进入对应群聊
- [x] T062 [US4] 在 `scripts/personal-sync-gate.js` 完成 US4 端到端断言，并验证正常网络下 95% mock 消息在 5 秒内可见

**Checkpoint**: WorkPet 已具备桌面入口所需的后台消息感知、隐私提醒、补拉和已读一致性。

---

## Phase 7: User Story 5 - 安全地保持和退出登录 (Priority: P2)

**Goal**: 同一账号可在多台设备保有独立会话；退出只撤销当前设备，本机不留账号密码，过期或上游撤销后重新登录。

**Independent Test**: 同账号登录两个设备，重启 Connector/WorkPet、主动退出其中一台、模拟 7 天到期和上游 token 失效，验证各设备状态及秘密存储边界。

### Tests for User Story 5

- [x] T063 [P] [US5] 在 `scripts/personal-session-lifecycle-gate.js` 编写双设备独立、单设备撤销、7 天到期、上游失效、Connector 重启和会话清理测试
- [x] T064 [P] [US5] 在 `apps/workpet/tests/sessionStore.test.mjs` 增加单活动账号、切换账号先退出、服务端不可达仍删除本机 token 和凭据库错误测试
- [x] T065 [P] [US5] 在 `scripts/secret-leak-gate.js` 扫描测试数据库、配置、日志和 WorkPet 普通存储，断言不存在测试密码或明文 token

### Implementation for User Story 5

- [x] T066 [US5] 在 `src/relay/userSessions.js` 完成当前设备撤销、过期清理、上游 401 级联失效、last-seen 更新和多设备隔离
- [x] T067 [US5] 在 `src/relay/userHandlers.js` 和 `src/relay/server.js` 实现 `POST /v1/user-sessions/current/revoke` 并确保重复退出幂等，保持现有 GET/POST/OPTIONS CORS 即可调用
- [x] T068 [US5] 在 `apps/workpet/ui/sessionStore.js` 和 `apps/workpet/ui/main.js` 完成退出顺序、单账号切换、过期重登及凭据库失败恢复
- [x] T069 [US5] 在 `scripts/personal-session-lifecycle-gate.js` 完成 US5 端到端断言并接入 `package.json` 的 `test:personal-session`

**Checkpoint**: 登录保持、独立撤销、过期和秘密保护满足规格，且不影响其他设备。

---

## Phase 8: Polish & Cross-Cutting Concerns

**Purpose**: 完成兼容回归、文档统一、性能与获批验证入口验收。

- [ ] T070 [P] 更新 `docs/workpet-connecter-design.md`，以个人账号/多群/用户选择 Agent 替代固定群和自动协调 Agent 的旧默认，并保留旧模式兼容说明
- [ ] T071 [P] 更新 `docs/workconnector-system-design.md` 和 `docs/scheduling-boundaries.md`，明确 `8080=正式生产`、`8081=灰度验证`、WorkPet 默认 `8080`，并保持旧 `prod/canary` 兼容映射一致
- [ ] T072 [P] 更新 `README.md` 和 `apps/workpet/config.example.json`，说明新版登录流程且移除让用户手填静态 token/group/agent 的默认步骤
- [ ] T073 在 `scripts/workpet-gate.js` 和 `scripts/relay-gate.js` 增加新旧通道及第一版范围回归，确认静态 pet token 旧接口仍可运行、个人路由不接受旧 token、未注册开机自启项，并且 UI/API 不暴露群管理、附件、搜索、编辑、删除或表情回应入口
- [ ] T074 在 `scripts/personal-performance-gate.js` 验证 2–3 个并发用户、全群 2 秒轮询、95% 五秒可见、权限缓存不超过 60 秒、历史首屏 3 秒内可交互，并记录 60 秒登录人工验收步骤
- [ ] T075 按 `specs/001-personal-workpanel-entry/quickstart.md` 运行全部本地门禁，并把命令、结果、时间和未验证项记录到 `specs/001-personal-workpanel-entry/evidence/local-validation.md`
- [ ] T076 在用户明确授权且 T006 完成后，优先对 `8081` 灰度入口运行 `scripts/personal-chat-e2e.js`；如指定验证默认 `8080` 正式入口则只执行获批范围内请求。计时验证 60 秒内完成端口选择、登录并进入授权群组，同时验证历史首屏 3 秒内可交互，并将脱敏结果写入对应 evidence 文件
- [ ] T077 检查 `git diff --check`、所有规格/契约/代码一致性和秘密扫描结果，并在 `specs/001-personal-workpanel-entry/evidence/final-review.md` 记录发布或修改真实环境前仍需的单独授权、备份和回滚条件

---

## Dependencies & Execution Order

### Phase Dependencies

- **Phase 1 Setup**: 可立即开始，不改变运行时行为。
- **Phase 2 Foundational**: 依赖 Setup；阻塞所有用户故事。T006 是真实 WorkPanel 接口实现的硬门槛。
- **US1**: 依赖 Foundational；交付个人身份、会话和群权限 MVP。
- **US2**: 依赖 US1 的个人身份与群权限；交付完整文字聊天。
- **US3**: 依赖 US2 的发送/历史路径；交付真实提及和 Agent 最终结果。
- **US4**: 依赖 US1 的授权群组与 US2 的消息模型；可与 US3 的后半段并行。
- **US5**: 依赖 US1 的会话基础；可在 US2–US4 开发期间并行，但最终门禁在它们之后执行。
- **Polish**: 依赖计划纳入发布的全部用户故事；`8080` 联调另需用户授权，`8081` 不在自动执行范围。

### User Story Dependency Graph

```text
Setup → Foundation → US1 ─┬→ US2 → US3 ─┐
                          │      └→ US4 ─┼→ Polish → 8080 验证
                          └────────→ US5 ─┘
```

### Within Each User Story

1. 先写契约/状态测试并确认失败。
2. 再实现数据访问和 WorkPanel adapter。
3. 再挂 Connector handlers/routes。
4. 再实现 WorkPet native/UI。
5. 最后运行该故事的独立端到端 gate。

### Parallel Opportunities

- T002、T003、T004 可并行。
- T009、T010 可并行；T011 与 T013 在接口约束确定后可并行。
- 每个故事中标记 `[P]` 的 Connector 测试、WorkPet 测试和独立前端模块可并行。
- US3 与 US4 在 US2 消息模型稳定后可由不同开发者并行。
- US5 的生命周期和秘密扫描可在 US2–US4 期间由独立开发者推进。
- T070、T071、T072 可并行，但必须在最终一致性审查前合并。

## Parallel Examples

### User Story 1

```text
Task T015: Connector 登录/权限契约测试
Task T017: WorkPet 安全凭据测试
Task T018: WorkPet 群组状态测试
```

### User Story 2

```text
Task T031: Connector 历史/发送契约测试
Task T032: WorkPet 消息状态测试
Task T033: Markdown 安全测试
```

### User Story 3

```text
Task T043: 提及与多 Agent 契约测试
Task T044: mention picker 测试
Task T045: 禁止流式输出门禁
```

### User Story 4

```text
Task T052: Connector 跨群同步测试
Task T053: WorkPet 气泡测试
Task T054: WorkPet 断线/游标测试
```

### User Story 5

```text
Task T063: 服务端多设备会话测试
Task T064: 本机凭据生命周期测试
Task T065: 秘密泄漏扫描
```

## Implementation Strategy

### MVP First

1. 完成 Phase 1 和 Phase 2。
2. 完成 US1（T015–T030）。
3. 停止并验证：用户能以本人账号登录、默认 `8080`、只能看到授权群组、重启可恢复。
4. MVP 通过后再进入完整聊天，避免一次性改动 WorkPet 与 Connector 的全部路径。

### Incremental Delivery

1. **US1**: 个人登录 + 授权群组。
2. **US2**: 完整文字历史 + 本人发送 + Markdown + 手动重试。
3. **US3**: `@用户/@Agent` + 多 Agent + 禁止流式输出。
4. **US4**: 全群后台同步 + 气泡 + 隐私模式 + 已读。
5. **US5**: 多设备、退出、过期和秘密保护完整门禁。
6. 本地全部通过后，单独获批真实联调；优先使用 `8081` 灰度，不自动触碰或修改 `8080` 正式环境。

## Notes

- 所有真实账号、密码、Connector token、WorkPanel token 和服务端主密钥都不得写入任务证据或版本库。
- T006 未完成时，允许用 mock 开发外部契约，但禁止为 WorkPanel 猜接口路径。
- 新个人通道不得调用旧 `pickSender`、`pickCoordinatorAgent` 或自动 `@Coordinator` 逻辑。
- Connector 只保存短期幂等和游标，不保存完整聊天记录。
- 每个 checkpoint 都可单独停止、演示和回滚；不得用“代码看起来正确”替代 gate 证据。
