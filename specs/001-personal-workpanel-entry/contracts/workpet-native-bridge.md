# WorkPet Native Credential Bridge Contract

## Boundary

原生层只提供 Windows 安全凭据存取，不承担登录、HTTP、群聊或权限逻辑。JavaScript 前端不得直接接触凭据库实现细节。

## Commands

### `save_session_credential`

输入：

```json
{
  "connectorOrigin": "https://www.coffeecookie.online",
  "environmentId": "8080",
  "deviceId": "installation-generated-id",
  "token": "opaque-connector-token"
}
```

行为：以固定服务名和稳定账户键覆盖保存 token。成功只返回 `{ "ok": true }`，不得回显 token。

### `load_session_credential`

输入：

```json
{
  "connectorOrigin": "https://www.coffeecookie.online",
  "environmentId": "8080",
  "deviceId": "installation-generated-id"
}
```

行为：存在时返回 token，不存在时返回 `null`。错误必须区分“未找到”和“凭据库不可用”。

### `delete_session_credential`

输入与读取相同。不存在也视为成功，使退出操作幂等。

## Security rules

- 服务名固定为 `com.linlis.workpet.connector`。
- account key 使用规范化 origin、environmentId 和 deviceId 构造；不得包含密码。
- token 不进入普通日志、错误字符串、localStorage、`~/.workpet/config.json` 或崩溃上下文。
- 前端只在内存中持有当前 token；窗口刷新后重新从凭据桥读取。
- 登录失败时不写凭据；登录成功且凭据写入失败时撤销刚创建的服务端会话，并提示用户重试。
- 退出顺序为：`POST /v1/user-sessions/current/revoke` 请求服务端撤销，随后无条件删除本机凭据。服务端不可达时仍删除本机凭据，并允许服务端会话自然到期。
- 原生命令只接受 `https` origin；本地开发可通过编译期调试配置显式允许 loopback，不允许任意明文远端地址。
