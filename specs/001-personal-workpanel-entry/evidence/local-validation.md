# Local validation evidence

Date: 2026-08-15 (UTC). Host: WSL2 / local Node. No cloud, nginx, or 8080/8081 services were modified.

Secret handling: this file records commands, UTC times, durations, exit codes, and skip reasons only. It does not contain passwords, JWTs, Connector tokens, or master keys.

## Commands run

| Command | Started (UTC) | Duration | Result |
|---|---|---|---|
| `npm test` | 2026-08-15T07:10:56Z | 2614 ms | pass (`SMOKE_OK`) |
| `npm run test:relay` | 2026-08-15T07:10:58Z | 2822 ms | pass (`RELAY_GATE_OK`; `RELAY_LIVE` unset, no real `:8081` send) |
| `npm run test:workpet` | 2026-08-15T07:16:26Z (rerun) | 2160 ms | pass (`WORKPET_GATE_OK`; `WORKPET_LIVE` unset) |
| `npm run test:personal-session` | 2026-08-15T07:11:05Z | 3922 ms | pass |
| `npm run test:personal-chat` | 2026-08-15T07:16:26Z (rerun after cache fix) | 52103 ms | pass |
| `npm run test:personal-performance` | 2026-08-15T07:11:12Z | 3263 ms | pass (`PERSONAL_PERFORMANCE_GATE_OK`) |
| `npm run test:ui` (`apps/workpet`) | 2026-08-15T07:16:26Z | 8145 ms | pass |
| `npm run build:ui` (`apps/workpet`) | 2026-08-15T07:17:00Z approx | ~4 s vite | pass (chunk size warning only) |
| `node scripts/secret-leak-gate.js` | 2026-08-15T07:17:10Z approx | <4 s | pass |
| `git diff --check` on feature files | 2026-08-15T07:17:10Z approx | <2 s | pass |

An earlier `npm run test:workpet` under Windows Node exited 9 after `WORKPET_GATE_OK` because `process.exit` raced socket close (`UV_HANDLE_CLOSING`). Gate now lets the event loop drain; rerun passed.

An earlier `npm run test:personal-chat` failed in `personal-sync-gate.js` after permission cache landed (stale groups caused a forbidden members call). Sync now invalidates cache on `GROUP_FORBIDDEN`; rerun passed.

## Not verified here

| Item | Reason |
|---|---|
| `RELAY_LIVE=1 npm run test:relay` canary send to `:8081` | Would mutate a real WorkPanel group; not authorized |
| `WORKPET_LIVE=1 npm run test:workpet` against `:80` | Would send a live pet chat; not authorized |
| `npm run test:canary` | Hits real `:8081`; out of local-safe scope |
| `cargo check --offline` / `cargo test` in `apps/workpet/src-tauri` | `cargo` not on PATH in this WSL environment |
| Windows Credential Manager restore / 60s human login timing | Requires WorkPet desktop + user at the keyboard |
| WorkPanel `cargo check` / `cargo test` | Out of Connector repo; WorkPanel working tree was dirty and left untouched |
| Real `8080` personal login e2e | See `8080-live.md`; no credentials in this environment |

## Performance gate (local fixture)

- Concurrent users: 2 (alice, bob)
- Poll interval: 2000 ms (config + `main.js`)
- History first screen: 13–20 ms (limit 3 s)
- Message visibility: 20/20 in ~51–56 ms (limit 95% in 5 s)
- Permission cache: configured 60 s, exercised with TTL=1 s
- 60s login: method recorded, result `not-run` (not fabricated)
