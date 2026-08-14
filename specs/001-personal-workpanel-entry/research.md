# Phase 0 Research: WorkPet 个人 WorkPanel 入口

## 1. 个人身份代理

**Decision**: WorkPet 使用现有 WorkPanel 账号登录 Connector；Connector 以该用户的上游会话代理操作，WorkPet 只获得独立的不透明设备会话 token。

**Rationale**: 消息发送者和群权限必须与 WorkPanel 当前用户一致，同时不能把上游凭据暴露到桌面前端。设备会话还能独立撤销、限制环境并统一处理上游过期。

**Alternatives considered**:

- 继续共享 root/服务账号：无法保证个人权限和发送者身份，拒绝。
- 将 WorkPanel token 直接返回 WorkPet：暴露上游凭据且难以统一撤销，拒绝。
- 新建 Connector 用户体系：会产生两套账号和权限，拒绝。

## 2. 密码与 token 保护

**Decision**: 密码只在一次 HTTPS 登录请求和上游登录调用的内存中短暂存在，不写数据库或日志。Connector 会话 token 使用强随机值并只保存哈希；上游 token 使用服务端环境主密钥进行认证加密后落库。

**Rationale**: 满足 7 天会话和 Connector 重启恢复，同时把数据库泄漏和日志泄漏的影响降到最低。

**Alternatives considered**:

- 明文保存上游 token：数据库泄漏即可直接访问 WorkPanel，拒绝。
- 只存内存：Connector 重启会让所有用户退出，不满足已确认需求。
- 保存账号密码后自动重登：扩大凭据风险，拒绝。

## 3. Windows 本机凭据

**Decision**: WorkPet 原生层使用 Rust `keyring` crate 的 Windows Credential Manager 后端；前端通过最小命令保存、读取和删除 Connector token。只启用所需 Windows 后端能力。普通偏好可以使用本地非安全存储，密码和 token 不可进入 JSON 配置或 localStorage。

**Rationale**: 用户明确要求保持登录但不保存密码，且现有 `~/.workpet/config.json` 不适合存放个人会话秘密。

**Alternatives considered**:

- 延续配置文件 token：容易被复制或误提交，拒绝。
- 浏览器 localStorage：WebView 脚本可直接读取，拒绝。
- 每次启动重新登录：不满足保持登录需求。

## 4. 实时同步方式

**Decision**: 第一版使用每 2 秒一次的跨群游标轮询；轮询在 WorkPet 运行期间持续，与聊天面板展开状态无关。协议保留以后替换长连接的空间。

**Rationale**: 当前仅 2–3 人使用，现有系统已有轮询和游标基础。该方案能达到 5 秒提醒目标，部署和 CORS 风险最低。

**Alternatives considered**:

- WebSocket：当前规模不需要额外连接生命周期和代理配置。
- SSE：仍需新增长连接代理和断线状态管理，收益有限。
- 仅打开面板时轮询：无法实现后台提醒，拒绝。

## 5. 权限一致性

**Decision**: WorkPanel 是授权权威。Connector 用当前用户上游身份获取群列表，并对群读取、发送和已读操作校验；群成员权限缓存最多 60 秒，明确拒绝和写操作不得被陈旧缓存放行。

**Rationale**: 客户端 group ID 可伪造，静态 pet 配置也不能代表当前用户权限。60 秒符合用户确认的撤权时限。

**Alternatives considered**:

- 完全信任登录时群列表：撤权无法及时生效，拒绝。
- 每次轮询都全量获取群列表：对上游压力不必要。
- Connector 自建权限表：会形成第二权限源，拒绝。

## 6. 消息权威与幂等

**Decision**: 新个人通道不复制完整聊天记录。历史和新消息正文按需从 WorkPanel 获取；Connector 只保存同步位置、已通知位置及带到期时间的 `clientMessageId → WorkPanel messageId` 幂等映射。

**Rationale**: 避免两套消息历史漂移，同时保证网络重试不会重复发送。

**Alternatives considered**:

- 把所有消息写入现有 `messages` 表：形成第二消息源，拒绝。
- 完全不保存幂等映射：超时重试可能重复发送，拒绝。
- 只在客户端去重：服务端已处理但响应丢失时仍会重复，拒绝。

## 7. `@Agent` 语义

**Decision**: WorkPet 提交原始正文和用户实际选择的 member IDs。Connector 不选择 sender、不添加协调 Agent、不改写正文；普通成员提及只产生提及，Agent 成员提及才由 WorkPanel 触发执行。

**Rationale**: 这与 WorkPanel 群聊的真实交互一致，并彻底移除当前 `pickSender` 与自动前缀导致的身份错误。

**Alternatives considered**:

- 沿用固定协调 Agent：不再是完整 WorkPanel 入口，拒绝。
- Connector 解析字符串猜测提及：容易匹配错重名成员，拒绝。

## 8. Agent 非流式结果

**Decision**: WorkPet 只显示离散的处理中/失败状态和最终群消息，丢弃或不订阅任何流式 delta。

**Rationale**: 用户明确禁止流式输出；最终群消息也是多设备一致的权威结果。

**Alternatives considered**:

- 前端合并流式片段：违反明确需求。
- Connector 缓存流后一次性返回：无必要复制内容，拒绝。

## 9. 环境标识与旧命名冲突

**Decision**: 新个人 API 的规范环境 ID 直接使用字符串 `8080` 和 `8081`，默认 `8080`；按 WorkPanel 权威部署文档记录 `8080=正式生产`、`8081=灰度验证`。启动时校验 ID 与后端 base URL 端口一致。旧 `prod/canary` 分别兼容映射至 `8080/8081`。

**Rationale**: 用户要求界面展示端口号，并多次纠正最终映射。使用端口作为 ID 可避免旧名称含义反转导致误路由。

**Alternatives considered**:

- 继续展示 canary/prod：与用户认知和最终决策冲突。
- 只改默认值、不校验 base URL：仍可能把 `8080` 发到 `8081`，拒绝。

## 10. 上游 WorkPanel 接口能力

**Decision**: 以语义适配器定义所需能力，不为未确认能力编造 HTTP 路径。当前本地代码只确认登录、健康、群列表、群详情和发送消息。实施第一步必须对目标 WorkPanel 代码或验证入口做只读能力清点，映射当前用户、历史分页、已读、增量消息及 Agent 状态；若缺失，停止该切片并提出独立 WorkPanel 变更。

**Rationale**: 上游仓库当前无法从本环境读取，历史和已读路径没有可靠证据。先冻结语义契约，可以并行完成 Connector/WorkPet mock 开发，又不会误改生产或依赖虚构接口。

**Alternatives considered**:

- 根据常见命名猜接口：高概率造成联调返工，拒绝。
- 让 Connector 自建历史和已读：违反 WorkPanel 唯一权威原则，拒绝。
- 立即修改 WorkPanel：超出当前授权和已确认范围，拒绝。

## 11. 兼容与发布

**Decision**: 新个人会话使用独立路由、鉴权类型和数据表；旧 pet token、固定实例及相关 gate 保留。先 mock，再只读清点上游，再优先在 `8081` 灰度验证；对默认 `8080` 正式入口的真实联调需要单独授权。

**Rationale**: 可快速让 2–3 人试用，同时给旧链路明确回滚面，遵守发布环境保护约束。

**Alternatives considered**:

- 原地替换 `/v1/chat` 语义：破坏现有测试和部署，拒绝。
- 未经授权直接在 `8080` 正式入口执行写入型联调：会影响真实用户与生产数据，拒绝。

## 12. Markdown 安全边界

**Decision**: 使用 `marked` 解析 Markdown，再由 `DOMPurify` 按白名单净化。禁止原始 HTML 和图片；仅允许段落、换行、强调、删除线、代码、代码块、引用、列表、标题、分隔线和链接。链接只允许 `http/https`，且必须由用户主动点击。

**Rationale**: Agent 回复需要正常显示 Markdown 和代码，同时不能让消息正文执行脚本、注入事件属性或自动打开外部资源。

**Alternatives considered**:

- 直接写入 `innerHTML`：存在脚本和协议注入风险，拒绝。
- 仅显示纯文本：不满足已确认的 Markdown/代码块体验。
- 允许任意原始 HTML：扩大攻击面，拒绝。
