# Quickstart Validation: WorkPet 个人 WorkPanel 入口

本指南用于实现完成后的验证。默认只使用本地 mock；真实环境优先使用 `8081` 灰度入口。WorkPet 产品默认仍选择 `8080` 正式入口，但本指南不会未经授权修改云服务器、nginx、防火墙、任一 WorkPanel 环境或数据结构。

## Evidence and secret handling

- Foundation：`specs/001-personal-workpanel-entry/evidence/foundation.md`
- Personal session：`specs/001-personal-workpanel-entry/evidence/personal-session.md`
- Chat and sync：`specs/001-personal-workpanel-entry/evidence/personal-chat.md`
- Final local validation：`specs/001-personal-workpanel-entry/evidence/local-validation.md`
- 真实环境验证：在 `evidence/` 下按环境单独命名

证据只记录命令、时间、状态码、合成 ID 和脱敏错误摘要。严禁写入真实密码、WorkPanel JWT、Connector session token、加密主密钥、Cookie、Authorization header 或未脱敏凭据响应。

## Prerequisites

- Node.js 18+
- Rust/Tauri 2 构建环境和 Windows WebView2
- 本地可写的临时 SQLite 数据库
- 一个仅用于验收、在 `8080` 拥有至少两个群组权限的普通 WorkPanel 账号
- Connector 会话加密主密钥通过运行环境提供；不得写入仓库或示例配置
- HTTPS 入口已允许 WorkPet Origin，并支持 `GET, POST, OPTIONS`、`Authorization` 与 `Content-Type` 的 OPTIONS 预检；本功能不要求新增 DELETE CORS

## 1. Baseline regression

在仓库根目录运行：

```powershell
npm test
npm run test:relay
npm run test:workpet
```

Expected:

- 三个现有门禁全部通过。
- 旧 pet token 登录、消息和撤销契约不变。
- 测试输出不包含任何真实 token 或密码。

## 2. Personal session contract with mock WorkPanel

实现后运行：

```powershell
npm run test:personal-session
npm run test:personal-chat
```

Expected:

- `8080` 为默认且精确路由到 mock `:8080`；`8081` 只有显式选择才使用。
- 两个权限不同的用户只看到各自群组。
- 数据库不含密码、明文 Connector token 或明文 WorkPanel token。
- 正式模式下，未携带受信任 `X-Forwarded-Proto=https` 的登录请求被拒绝；伪造该头但请求不来自 loopback 代理时同样被拒绝。
- 同一账号的两台模拟设备会话相互独立。
- 相同 `clientMessageId` 重试不会向 mock WorkPanel 发送两次。
- 普通用户提及不创建 run；一个或多个 Agent 提及分别产生 run。
- 同步响应没有流式 delta。

## 3. WorkPanel capability inventory (read-only)

在任何真实发送测试前，按 [workpanel-adapter.md](contracts/workpanel-adapter.md) 完成能力映射。只允许：

- 阅读目标版本源码或官方接口定义；或
- 用测试账号执行 GET/OPTIONS 和登录后的只读请求。

不得猜测历史、已读或增量接口。任何必需能力缺失时停止联调，记录缺口并单独评估 WorkPanel 变更。

Expected:

- Adapter 映射表没有“待只读确认”。
- 已验证 `/api/groups` 只返回当前用户授权群组。
- 已验证群组详情、历史、已读和 run 查询在无权限时会拒绝。

## 4. WorkPet UI and secure credential checks

```powershell
Set-Location apps\workpet
npm run test:ui
npm run build:ui
cargo test --manifest-path src-tauri\Cargo.toml
```

Expected:

- 登录页只展示 `8080`、`8081`，默认 `8080`。
- 密码提交后清空；普通本地存储和 `~/.workpet/config.json` 不含 token/password。
- 重启 WorkPet 可从 Windows 安全凭据库恢复有效会话。
- 退出后当前设备 token 消失，另一模拟设备仍可用。
- Markdown、代码块和链接安全呈现；链接不会自动打开。
- `@` 候选标注 user/Agent，多 Agent 提及被完整保留。
- 应用没有注册 Windows 开机自启项；右键菜单“退出 WorkPet”可完整退出，关闭聊天框只收起。
- 第一版界面和个人 API 不提供群管理、附件、搜索、编辑、删除或表情回应入口。

## 5. Authorized end-to-end test

仅在用户确认公网入口和测试账号后执行：

1. WorkPet 选择 `8080` 并以普通账号登录。
2. 确认只显示该账号已有权限群组。
3. 查看最新历史并向上加载一页。
4. 发送普通文字、Markdown、`@用户`、`@单个 Agent` 和 `@多个 Agent`。
5. 收起聊天框，从另一个账号向两个有权限群组发消息。
6. 断开网络后恢复，检查补拉、去重和未读同步。
7. 在 WorkPanel 撤销一个群权限，验证 1 分钟内 WorkPet 禁止继续访问。
8. 退出 WorkPet 当前账号，验证 token 立即失效。

Expected:

- 消息发送者始终是登录用户本人。
- Agent 仅被显式提及时运行，界面只显示处理中/失败/最终回复。
- 95% 新消息 5 秒内出现；自己发送的消息不弹气泡。
- 隐私模式气泡不显示群名、发送者或摘要。
- WorkPet 与 WorkPanel 已读状态一致。
- 本次验证没有请求 `8081`。
- 首次使用者可在 60 秒内完成选择端口、登录并进入一个授权群组；群历史首屏在正常网络下 3 秒内可交互。

## 6. Release gate

只有以下条件全部满足后，才能另行申请在真实环境联调：

- 所有 baseline、个人会话、WorkPet 和 `8080` 端到端门禁通过。
- 旧 pet API 回归通过。
- 无密码/token 日志或普通文件落盘。
- 环境映射启动校验通过。
- 用户明确授权目标环境与允许的请求范围；任何部署或配置变更另需备份、回滚和最小改动方案。
