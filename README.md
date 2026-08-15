# WorkPanelConnecter

多 WorkPanel 协同的 **调度中继 + CLI**。只做调度，不做业务。桌宠 UI 在同仓 **WorkPet**（独立应用）。

## 文档

| 文档 | 说明 |
|------|------|
| [交接 / Owner](docs/HANDOFF-codex-goal.md) | 当前 **cs** 实现；codex 搁置 |
| [实现计划](docs/superpowers/plans/2026-08-06-workpet-connecter-relay.md) | Phase 0–5 |
| [WorkPet 设计](docs/workpet-connecter-design.md) | D1–D12 |
| [调度边界](docs/scheduling-boundaries.md) | In/Out |
| [Roadmap](docs/ROADMAP.md) | 阶段总览 |

## 中继（个人入口 + 旧 pet 兼容）

WorkPet **默认**只配置 Connector HTTPS 地址，用 WorkPanel 账号登录，访问该账号已授权的群组；Agent 由用户显式 `@`。环境：`8080` = 正式（默认），`8081` = 验证（显式选择）。

```bash
cp config/relay.example.json config/relay.json   # 含 personalAccess + 可选 pets[]；已 gitignore
# 开发（免 root）：
CONNECTER_RELAY_PORT=9080 CONNECTER_RELAY_CONFIG=config/relay.json npm run relay

# 探活
curl -sS http://127.0.0.1:9080/v1/health

# 个人通道：列出环境（默认 8080）
curl -sS http://127.0.0.1:9080/v1/user-environments
```

WorkPet 示例配置见 `apps/workpet/config.example.json`：新版只有 `connecterBaseUrl`。静态 token/group/agent 仅在 `legacyMode=true` 时使用。

生产听 **:80**（外层 HTTPS）。个人默认路由 WP `:8080`。SQLite：`data/connector.db`（WAL）。

门禁：`npm test` · `npm run test:personal-session` · `npm run test:personal-chat` · `npm run test:relay`（旧 pet 兼容，含幂等/回显/死信/revoke）

### 兼容：旧 pet token 通道

仅用于已有 `pets[].token` 部署，不是新用户默认步骤：

```bash
curl -sS -H "Authorization: Bearer <legacy-pet-token>" \
  -H 'content-type: application/json' \
  -d '{"id":"msg_demo_1","group":"灰度测试","prompt":"hello"}' \
  http://127.0.0.1:9080/v1/chat
```

## CLI / 门禁

```bash
npm test              # mock 自包含
npm run test:canary   # 直连 WP 灰度（禁 :8080）
npm run test:relay    # 中继门禁（开发 9080 → canary）
```

## 开发约定

- 代码写在仓库根 / `src/` / `bin/` / `apps/`；勿写入 `.linlis/agents/`
- 实现 Owner：**cs**（codex 通道恢复前）
- 勿 WP promote；勿改云上 8080/8081/9080。WorkPet 个人默认 `8080`；旧 pet 仍勿默认打 prod

## Spec Kit / 多 Agent 协作

仓库已接入 GitHub Spec Kit `v0.16.3` 的 Codex skills 集成。后续中大型功能以 `specs/<NNN-feature>/` 为单一功能规格入口；现有 `docs/` 是架构与历史决策基线，只引用、不复制。

推荐工作流：

```text
$speckit-specify
$speckit-clarify      # 需求存在歧义时
$speckit-plan
$speckit-tasks
$speckit-analyze
$speckit-implement
$speckit-converge
```

项目原则见 [`.specify/memory/constitution.md`](.specify/memory/constitution.md)。Codex skills 位于 `.agents/skills/`，应随仓库提交，供所有 Agent 使用。

新机器安装相同版本的管理 CLI：

```powershell
python -m pip install --user uv
python -m uv tool install specify-cli --from git+https://github.com/github/spec-kit.git@v0.16.3
specify integration status
```
