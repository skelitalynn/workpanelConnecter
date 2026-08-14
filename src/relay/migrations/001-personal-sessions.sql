CREATE TABLE IF NOT EXISTS workpanel_users (
  id TEXT PRIMARY KEY,
  environment_id TEXT NOT NULL CHECK (environment_id IN ('8080', '8081')),
  wp_user_id TEXT NOT NULL,
  username TEXT NOT NULL,
  display_name TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (environment_id, wp_user_id)
);

CREATE TABLE IF NOT EXISTS user_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  environment_id TEXT NOT NULL CHECK (environment_id IN ('8080', '8081')),
  connector_token_hash TEXT NOT NULL UNIQUE,
  upstream_token_ciphertext TEXT NOT NULL,
  upstream_token_nonce TEXT NOT NULL,
  upstream_token_tag TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'revoked', 'expired', 'upstream_invalid')),
  expires_at TEXT NOT NULL,
  last_seen_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  revoked_at TEXT,
  FOREIGN KEY (user_id) REFERENCES workpanel_users(id)
);

CREATE TABLE IF NOT EXISTS session_group_cursors (
  session_id TEXT NOT NULL,
  group_id TEXT NOT NULL,
  last_synced_cursor TEXT,
  last_notified_message_id TEXT,
  last_read_message_id TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (session_id, group_id),
  FOREIGN KEY (session_id) REFERENCES user_sessions(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS message_dedup (
  session_id TEXT NOT NULL,
  client_message_id TEXT NOT NULL,
  group_id TEXT NOT NULL,
  content_digest TEXT NOT NULL,
  wp_message_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'accepted', 'failed')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL,
  PRIMARY KEY (session_id, client_message_id),
  FOREIGN KEY (session_id) REFERENCES user_sessions(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_workpanel_users_environment
  ON workpanel_users(environment_id, wp_user_id);
CREATE INDEX IF NOT EXISTS idx_user_sessions_user_status
  ON user_sessions(user_id, status);
CREATE INDEX IF NOT EXISTS idx_user_sessions_expiry
  ON user_sessions(expires_at);
CREATE INDEX IF NOT EXISTS idx_message_dedup_expiry
  ON message_dedup(expires_at);
