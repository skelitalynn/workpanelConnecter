# Data Model: WorkPet 个人 WorkPanel 入口

## Design rules

- WorkPanel 是用户、群组、成员、消息、Agent 结果和已读状态的权威来源。
- Connector 只持久化身份映射、设备会话、同步位置和短期幂等信息。
- 新表不改变旧 `pets`、`agent_instances`、`sessions`、`messages`、`runs` 和 `delivery_log` 的含义。
- 所有时间使用 UTC；所有上游 ID 作为不透明字符串处理。

## Entity: `workpanel_users`

代表某个 WorkPanel 入口中的现有用户身份，不是新账号。

| Field | Type | Rules |
|-------|------|-------|
| `id` | text | Connector 内部 UUID，主键 |
| `environment_id` | text | 仅 `8080` 或 `8081` |
| `wp_user_id` | text | 上游用户 ID，不透明 |
| `username` | text | 用于展示/审计，不保存密码 |
| `display_name` | text | 可空，上游显示名 |
| `created_at` | datetime | 创建时间 |
| `updated_at` | datetime | 最近同步时间 |

**Uniqueness**: `(environment_id, wp_user_id)` 唯一。

## Entity: `user_sessions`

代表一台 WorkPet 设备在一个 WorkPanel 入口中的独立登录。

| Field | Type | Rules |
|-------|------|-------|
| `id` | text | `usess_<uuid>`，主键 |
| `user_id` | text | 外键到 `workpanel_users.id` |
| `device_id` | text | 随安装生成的稳定随机 ID，不使用硬件指纹 |
| `environment_id` | text | 与用户环境一致，仅 `8080/8081` |
| `connector_token_hash` | text | 唯一；只存强随机 token 的哈希 |
| `upstream_token_ciphertext` | blob/text | 认证加密后的 WorkPanel token |
| `upstream_token_nonce` | blob/text | 每次加密唯一 |
| `upstream_token_tag` | blob/text | 完整性校验标签 |
| `status` | text | `active`、`revoked`、`expired`、`upstream_invalid` |
| `expires_at` | datetime | 创建后 7 天，不滑动延长 |
| `last_seen_at` | datetime | 最近成功鉴权时间 |
| `created_at` | datetime | 创建时间 |
| `revoked_at` | datetime | 可空 |

**Validation**:

- 数据库中不得出现密码、明文 Connector token 或明文上游 token。
- `environment_id` 不接受客户端在会话创建后修改。
- 读取加密 token 失败时会话转为 `upstream_invalid`，不得降级到共享账号。

### State transitions

```text
active ──用户退出────────> revoked
active ──到达 expires_at─> expired
active ──上游拒绝/解密失败> upstream_invalid

revoked / expired / upstream_invalid 均不可恢复，只能重新登录生成新会话。
```

## Entity: `session_group_cursors`

保存设备会话对各群的同步和提醒位置，不保存消息正文。

| Field | Type | Rules |
|-------|------|-------|
| `session_id` | text | 外键到 `user_sessions.id` |
| `group_id` | text | WorkPanel 群组 ID |
| `last_synced_cursor` | text | 上游或 Connector 不透明游标，可空 |
| `last_notified_message_id` | text | 最后已产生气泡的消息 ID，可空 |
| `last_read_message_id` | text | 最近确认已读消息 ID，可空；WorkPanel 仍为权威 |
| `updated_at` | datetime | 更新时间 |

**Primary key**: `(session_id, group_id)`。

## Entity: `message_dedup`

短期保存发送幂等映射，不承担聊天历史。

| Field | Type | Rules |
|-------|------|-------|
| `session_id` | text | 外键到 `user_sessions.id` |
| `client_message_id` | text | WorkPet 为一次发送生成的稳定 ID |
| `group_id` | text | 目标群组 |
| `wp_message_id` | text | 上游接受后返回的消息 ID；失败前可空 |
| `status` | text | `pending`、`accepted`、`failed` |
| `created_at` | datetime | 创建时间 |
| `expires_at` | datetime | 到期后可清理，默认保留 7 天 |

**Primary key**: `(session_id, client_message_id)`。

**Rules**:

- 相同键和相同正文摘要重试返回原结果，不再次发送。
- 相同键但群组或正文摘要不同返回冲突。
- 不保存完整正文；只保留用于检测冲突的不可逆摘要。

## Local WorkPet state

### Secure credential

| Key | Value | Rules |
|-----|-------|-------|
| service | `com.linlis.workpet.connector` | 固定服务名 |
| account | Connector origin + environment + device ID 的稳定键 | 不含用户名或密码 |
| secret | Connector 会话 token | 仅原生安全凭据桥可读写 |

### Non-sensitive preferences

- `deviceId`: 随安装生成的随机 ID。
- `lastEnvironment`: 默认 `8080`。
- `lastGroupId`: 上次查看的有权限群组；失去权限后清除。
- `privacyMode`: `false` 为默认。
- `petScale`: 沿用现有设置。

不得放入本地普通存储：密码、Connector token、WorkPanel token。

## External read models (not persisted as authority)

### GroupSummary

- `id`, `name`, `unreadCount`, `lastMessagePreview`, `lastMessageAt`

### GroupMember

- `id`, `displayName`, `kind` (`user` 或 `agent`), `active`

### ChatMessage

- `id`, `groupId`, `sender`, `content`, `mentionMemberIds`, `createdAt`, `agentRunState?`

这些对象来自 WorkPanel，并可在内存中短暂缓存；缓存失效不得改变上游权威状态。

## Migration and rollback

1. 通过版本化迁移新增 `workpanel_users`、`user_sessions`、`session_group_cursors` 和 `message_dedup`。
2. 不重命名、不回填、不删除任何旧表。
3. 新路由关闭时，旧 pet token 继续使用原表和原处理器。
4. 回滚应用版本前保留新表；旧版本不会读取它们。
5. 删除新表或会话数据属于独立清理操作，不作为自动回滚步骤。
