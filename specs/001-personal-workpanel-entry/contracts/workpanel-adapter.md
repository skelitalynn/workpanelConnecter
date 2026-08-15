# WorkPanel Personal Adapter Contract

## Purpose

本契约记录 Connector 对 WorkPanel 个人账号能力的真实适配方式。映射依据为本地 WorkPanel 源码 `src-tauri/src/web.rs`、`src-tauri/src/db.rs`、`src-tauri/src/models.rs` 与 `docs/version-pipeline.md` 的只读检查。

环境语义固定为：`8080` 是正式生产，`8081` 是灰度验证。WorkPet 默认选择 `8080`，但这不授权 Connector 部署或修改正式环境。

## Identity context

每次调用携带不可变的服务端会话上下文：

- `environmentId`: `8080` 或 `8081`
- `upstreamToken`: 当前用户登录获得的 WorkPanel JWT
- `wpUserId`: 从 JWT 验证结果获得的当前用户 ID

Adapter 不接受客户端覆盖 `wpUserId` 或任意指定发送者。Connector 不得把上游 JWT 返回给 WorkPet。

## Confirmed capability mapping

### Login and current user

- `POST /api/auth/login`：提交 WorkPanel 用户名和密码，获取上游 JWT。
- `GET /api/auth/verify`：使用 `Authorization: Bearer <JWT>`，返回 `sub`、`username`、`isAdmin`。
- 密码只用于一次登录请求，不落库、不记录日志；JWT 由 Connector 加密保存。

### Authorized groups

- `GET /api/groups`：返回当前用户可访问的群组摘要及 `unreadCount`。
- 非管理员查询由 `get_groups_for_user(conn, claims.sub)` 过滤，只包含通过 `auth_user_id` 关联的活跃用户成员所在且未隐藏的群组。
- `GET /api/groups/{id}`：调用 `require_group_access` 后返回 `GroupState`，包括 `group`、`members`、最近消息、runs、`messagesHasMore` 和 `messagesTotal`。
- **副作用**：读取群详情会调用 `mark_group_read` 清除该群未读。因此只允许在用户主动打开群聊时调用，禁止作为后台轮询接口。
- `GET /api/groups/{group_id}/members`：群权限检查后返回只读成员列表，**不**改变未读。后台同步用此接口解析发送者显示名，不得改用群详情。

### Message history

- 首屏：用户主动打开群聊时，使用 `GET /api/groups/{id}` 返回的最近消息。
- 旧消息分页：`GET /api/groups/{groupId}/messages?beforeCreatedAt=<timestamp>&beforeId=<id>&limit=<1..200>`。
- 分页响应为 `{ messages, hasMore }`，游标由最旧一条消息的 `createdAt + id` 组成。
- 当前 Message 响应包含稳定 ID、groupId、senderMemberId、content、status、createdAt、parentRunId、hasThinking、hasArtifact；响应模型不直接包含 mention member IDs。

### Send message and mentions

- `POST /api/messages`
- 请求：`groupId`、`senderMemberId`、`content`、`mentionMemberIds`。
- Connector 必须从当前用户在目标群的活跃 member 中解析 `senderMemberId`；不得信任 WorkPet 提交 sender。
- WorkPanel 会验证群权限、发送者成员状态；非管理员只能以 `auth_user_id == claims.sub` 的成员身份发送。
- 正文和 mention member IDs 原样传递；WorkPanel 返回 `{ message, runIds }`。

### Read state

- `PUT /api/groups/{groupId}/read`：验证群权限后，将该群 `last_read_at` 更新为当前时间。
- 上游是群级时间戳语义，不支持指定 `throughMessageId`。Connector 外部契约可以接收该字段用于幂等和客户端状态，但适配到上游时属于“标记当前群截至调用时已读”。
- 多设备最终一致性来自 WorkPanel 的 `group_read_cursors`，不是 Connector 自建完整聊天副本。

### Incremental events

- WorkPanel 提供 `GET /ws?token=<JWT>`，但 **Connector 当前实现未接入上游 WebSocket**。
- 后台同步对每个授权群用只读 REST 合成游标：`GET /api/groups`（未读/权限）+ `GET /api/groups/{id}/members`（发送者姓名）+ `GET /api/groups/{id}/messages`（`beforeCreatedAt`/`beforeId` 向后翻到会话游标之后）。
- Connector 向 WorkPet 暴露自己的短期 `/v1/user-sync` 游标；不要把实现描述成已维护上游 WS。
- 禁止为后台同步调用群详情，因为它会误清未读。

### Agent run status and non-streaming rule

- `GET /api/groups/{groupId}/runs`
- `GET /api/groups/{groupId}/runs/active`
- 即使上游路由位于认证中间件后，Connector 仍须先用授权群组白名单验证 groupId，再返回 run 状态。
- WorkPet 只接收离散的 `processing/completed/failed` 状态与最终消息；Connector 丢弃 token delta、chunk 或其他流式片段。

## Error mapping

| WorkPanel outcome | Connector semantic error |
|---|---|
| 登录凭据错误 | `INVALID_CREDENTIALS` |
| token 到期或无效 | `UPSTREAM_SESSION_INVALID`，并撤销当前 Connector 会话 |
| 群组无权限 | `GROUP_FORBIDDEN` |
| 群组、消息或 run 不存在 | `NOT_FOUND` |
| 超时、连接失败或 5xx | `UPSTREAM_UNAVAILABLE` |
| 请求字段无效 | `BAD_REQUEST` |

错误正文不得包含账号密码、上游 JWT、Connector token 或 WorkPanel 内部堆栈。

## Capability inventory

| Capability | Actual method/path | Pagination/cursor | Auth and permission behavior |
|---|---|---|---|
| current user | `GET /api/auth/verify` | — | Bearer JWT；返回 `sub/username/isAdmin` |
| groups | `GET /api/groups` | 无分页 | 非管理员按 `claims.sub` 过滤 |
| group detail | `GET /api/groups/{id}` | 最近消息 + `messagesHasMore` | 检查群权限；读取会清未读；仅用户打开群聊 |
| members | `GET /api/groups/{id}/members` | 无分页 | 检查群权限；**不清未读**；后台同步用 |
| history | `GET /api/groups/{id}/messages` | `beforeCreatedAt + beforeId + limit` | 检查群权限 |
| send | `POST /api/messages` | — | 检查群权限与 sender 所属用户 |
| read | `PUT /api/groups/{id}/read` | 群级当前时间 | 检查群权限 |
| incremental events | 授权群 REST 合成游标（非 WS） | Connector 自建 `/v1/user-sync` cursor | 按最新授权群过滤；未实现上游 WebSocket |
| run status | `GET /api/groups/{id}/runs`、`/runs/active` | 按上游响应 | Connector 必须先验证群权限 |

## Implementation consequences

1. WorkPet 继续每 2 秒轮询 Connector 的 `/v1/user-sync`，不直接连接 WorkPanel WebSocket。
2. Connector 用授权群 REST 合成增量（groups + members + messages after cursor），放入短期事件缓冲区。
3. 权限列表最多缓存 60 秒；缓存过期后重新拉取 `GET /api/groups`。
4. 用户主动打开群聊才读取群详情并同步已读；后台提醒不得改变 WorkPanel 未读状态。
5. 不把完整历史永久复制到 Connector。
