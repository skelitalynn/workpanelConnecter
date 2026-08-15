# Final review

Date: 2026-08-15. Branch: `agent/workpet-live2d` (Connector). No push.

## Checks

| Check | Result |
|---|---|
| `git diff --check` on feature files (`README`, `docs`, `scripts`, `specs`, `src`, `package.json`) | pass |
| `git diff --check` including dirty `.specify/*.json` | fail (CRLF / trailing CR from Spec Kit; **not committed**) |
| Spec / contract / implementation | aligned: personal login default, `8080` default / `8081` explicit, REST composite sync, `GET /api/groups/{id}/members` for background names, no upstream WebSocket |
| `node scripts/secret-leak-gate.js` | pass |
| Manual secret scan of this session’s commits | no real passwords, JWTs, Connector tokens, or master keys added |

## Remaining gaps before a real deploy

These still need **separate user authorization**. Do not treat this review as a release.

1. **WorkPanel members API**: local commit `77a606c` (`GET /api/groups/{id}/members`) must be on the target WorkPanel before production background sync. Do not push `master` directly; use a feature branch + PR if publishing.
2. **Backup**: snapshot Connector sqlite (`data/connector.db`), `config/relay.json`, and nginx `/v1` proxy config before any server change.
3. **Rollback**: revert Connector to the last known systemd unit + previous `relay.json`; keep WorkPanel 8080/8081 processes unchanged unless a WorkPanel PR is merged.
4. **TLS / CORS**: confirm HTTPS origin for WorkPet still allows `GET, POST, OPTIONS` with `Authorization` and `Content-Type`. No DELETE CORS required.
5. **Live 8080 e2e**: still unrun (`evidence/8080-live.md`).
6. **Windows `cargo` / Credential Manager**: not re-checked in this WSL session.
7. **Live pet canary gate**: `RELAY_LIVE=1` / `WORKPET_LIVE=1` not run; old pet token path is covered locally except real `:8081` dispatch.

## Do not do without a new explicit grant

- `git push` of Connector or WorkPanel
- nginx / firewall / security-group edits
- restart or deploy of 8080, 8081, or 9080
- promote/freeze WorkPanel slots
