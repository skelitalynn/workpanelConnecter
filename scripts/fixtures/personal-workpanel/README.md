# Personal WorkPanel fixture

本目录只保存固定测试数据，不得写入真实账号、密码或 token。

## Users and permissions

| User | Synthetic password | Accessible groups |
|---|---|---|
| `alice` (`user-alice`) | `fixture-alice-password` | `group-alpha`, `group-shared` |
| `bob` (`user-bob`) | `fixture-bob-password` | `group-beta`, `group-shared` |

错误密码必须认证失败。两个用户的群组列表必须不同，且不能读取或发送到未授权群。

## Groups and members

- `group-alpha`：Alice、普通用户 Carol、Agent `agent-reviewer`、Agent `agent-coder`。
- `group-beta`：Bob、普通用户 Dave、Agent `agent-reviewer`。
- `group-shared`：Alice、Bob、Agent `agent-helper`。
- 每个用户成员关联自己的 `authUserId`；mock 必须拒绝冒充其他成员发送。

## Messages, runs, read and revocation

- 每群至少 25 条按 `createdAt + id` 稳定排序的消息，覆盖首屏与向前分页。
- `@普通用户` 不创建 run；每个 `@Agent` 创建独立 run。
- run 仅产生 `processing/completed/failed` 离散状态，不产生流式 token。
- 相同 idempotency key 重试只能创建一条消息。
- 群摘要维护 `unreadCount`，显式 read 清零。
- 测试可撤销 Alice 对 `group-alpha` 的权限；撤销后 detail、history、send、read、runs 均拒绝。
- 所有场景必须可重置，以保证测试可重复运行。
