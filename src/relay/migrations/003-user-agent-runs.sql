CREATE TABLE IF NOT EXISTS user_agent_runs (
  session_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  group_id TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  PRIMARY KEY (session_id, run_id),
  FOREIGN KEY (session_id) REFERENCES user_sessions(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_user_agent_runs_expiry
  ON user_agent_runs(expires_at);
