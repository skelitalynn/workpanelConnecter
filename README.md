# WorkPanelConnecter

连接 **各 WorkPanel（云端群组）** 与 **DeepSeek Harness（本机/远端 Agent 执行）** 的 **桥上中继 + CLI**。只做调度，不做业务。桌宠 UI：同仓 **WorkPet**。

桥接定位与设计见 [docs/bridge-deepseek-harness.md](docs/bridge-deepseek-harness.md)。

**MVP（Phase 0–4）已完成** · 下一步见 [NEXT-DEV-PATH](docs/NEXT-DEV-PATH.md)

## 启动方式

### 1. Connecter CLI（交互式命令行）

```bash
npm start
```

启动交互式 REPL，支持 `/chat`、`/show-server`、`/help` 等命令。

### 2. Connecter Relay（个人入口 + 旧 pet 兼容）

WorkPet **默认**只配置 Connector HTTPS 地址，用 WorkPanel 账号登录，访问该账号已授权的群组；Agent 由用户显式 `@`。环境：`8080` = 正式（默认），`8081` = 验证（显式选择）。

```bash
cp config/relay.example.json config/relay.json

# 开发模式，端口 9080
CONNECTER_RELAY_PORT=9080 CONNECTER_RELAY_CONFIG=config/relay.json npm run relay
```

生产经 nginx `:80` → systemd `:9080`，见 [deploy/README.md](deploy/README.md)。

```bash
# 个人通道：列出环境（默认 8080）
curl -sS http://127.0.0.1:9080/v1/user-environments
```

WorkPet 示例配置见 `apps/workpet/config.example.json`：新版只有 `connecterBaseUrl`。静态 token/group/agent 仅在 `legacyMode=true` 时使用。

生产听 **:80**（外层 HTTPS）。个人默认路由 WP `:8080`。SQLite：`data/connector.db`（WAL）。

### 兼容：旧 pet token 通道

仅用于已有 `pets[].token` 部署，不是新用户默认步骤：

```bash
curl -sS -H "Authorization: Bearer <legacy-pet-token>" \
  -H 'content-type: application/json' \
  -d '{"id":"msg_demo_1","group":"灰度测试","prompt":"hello"}' \
  http://127.0.0.1:9080/v1/chat
```

### 3. WorkPet 桌面应用（Tauri 2）

```bash
cd apps/workpet
npm install
npm run dev          # 开发模式（tauri dev）
```

仅调 UI 时，可用浏览器直接打开 `apps/workpet/ui/index.html`（或本地静态服务）；完整桌宠窗体仍需 `npm run dev`。

桌面配置：复制 `apps/workpet/config.example.json` → `~/.workpet/config.json`，详见 [apps/workpet/README.md](apps/workpet/README.md)。

### 4. 测试

```bash
npm test                # 冒烟测试（mock）
npm run test:personal-session
npm run test:personal-chat
npm run test:canary     # 直连 WP 灰度 :8081
npm run test:relay      # 中继网关门禁
npm run test:runner     # 可插拔 runner 队列/串行/TTL（无 WP）
npm run test:e2-canary  # E2 实调用 canary :8081 + wp-runner（无 mock）
```

可选：`npm run test:e2e-resume`（杀进程续投）、`npm run test:workpet`。

## 前置依赖

- **Node.js ≥ 18**（跑 CLI / 测试）；**Relay 建议 Node ≥ 22.5**（使用 Node 内置 `node:sqlite`，**不是** `better-sqlite3`）
- WorkPet 桌面应用还需要 **Rust 工具链** 和 **Tauri 2** 系统依赖（Windows：VS Build Tools + WebView2；macOS：Xcode CLI Tools）
- 联调真实调度需 WorkPanel **canary**（默认 `:8081`）可达；默认禁止打 prod

## 文档

| 文档 | 说明 |
|------|------|
| [桥接设计（WorkPanel × DeepSeek Harness）](docs/bridge-deepseek-harness.md) | 本项目定位：连接各 WP 与 dsh 的桥上中继 |
| [下一步路径](docs/NEXT-DEV-PATH.md) | P0–P3 开发顺序 |
| [演进方向（Raft/本机 Agent）](docs/CONNECTER-EVOLUTION.md) | **2026-08-10 战略答复：E1–E4** |
| [Relay API 契约](docs/api-relay.md) | `/v1/*` 冻结契约 |
| [运维手册](deploy/README.md) | 备份 / token / systemd |
| [Roadmap](docs/ROADMAP.md) | Phase 0–5 状态 |
| [系统设计](docs/workconnector-system-design.md) | N1–N3 规范 |
| [E2E 清单](docs/workpet-e2e-checklist.md) | E1–E8 |

## 约定

- 代码写在仓库根 / `src/` / `bin/` / `apps/`；勿写入 `.linlis/agents/`
- 实现 Owner：**cs**（codex 通道恢复前）
- 勿 WP promote；勿改云上 8080/8081/9080。WorkPet 个人默认 `8080`；旧 pet 仍勿默认打 prod
- `config/relay.json` 含 token，已 gitignore，勿提交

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
