PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS teams (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  heartbeat_key_hash TEXT,
  heartbeat_key_created_at TEXT,
  heartbeat_key_created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  email TEXT NOT NULL COLLATE NOCASE UNIQUE,
  password_hash TEXT NOT NULL,
  data TEXT NOT NULL,
  token_version INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS users_team_idx ON users(team_id, created_at);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS sessions_lookup_idx ON sessions(token_hash, expires_at);
CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions(user_id);

CREATE TABLE IF NOT EXISTS monitors (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  type TEXT NOT NULL,
  status TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  heartbeat_slug TEXT,
  next_check_at INTEGER NOT NULL DEFAULT 0,
  last_evaluated_at INTEGER NOT NULL DEFAULT 0,
  data TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(team_id, heartbeat_slug)
);
CREATE INDEX IF NOT EXISTS monitors_team_idx ON monitors(team_id, type, status);
CREATE INDEX IF NOT EXISTS monitors_due_idx ON monitors(is_active, next_check_at) WHERE is_active = 1;
CREATE INDEX IF NOT EXISTS monitors_heartbeat_idx ON monitors(heartbeat_slug) WHERE heartbeat_slug IS NOT NULL;

CREATE TABLE IF NOT EXISTS checks (
  id TEXT PRIMARY KEY,
  monitor_id TEXT NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
  team_id TEXT NOT NULL,
  status INTEGER NOT NULL,
  response_time REAL NOT NULL DEFAULT 0,
  created_ms INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS checks_monitor_time_idx ON checks(monitor_id, created_ms DESC);
CREATE INDEX IF NOT EXISTS checks_team_time_idx ON checks(team_id, created_ms DESC);
CREATE INDEX IF NOT EXISTS checks_retention_idx ON checks(created_ms);

CREATE TABLE IF NOT EXISTS documents (
  collection TEXT NOT NULL,
  id TEXT NOT NULL,
  team_id TEXT,
  parent_id TEXT,
  data TEXT NOT NULL,
  created_ms INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(collection, id)
);
CREATE INDEX IF NOT EXISTS documents_team_idx ON documents(collection, team_id, created_ms DESC);
CREATE INDEX IF NOT EXISTS documents_parent_idx ON documents(collection, parent_id, created_ms DESC);

CREATE TABLE IF NOT EXISTS docker_logs (
  id TEXT PRIMARY KEY,
  monitor_id TEXT NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
  team_id TEXT NOT NULL,
  container_name TEXT NOT NULL,
  checked_ms INTEGER NOT NULL,
  checked_at TEXT NOT NULL,
  r2_key TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS docker_logs_cursor_idx ON docker_logs(monitor_id, container_name, checked_ms DESC);
CREATE INDEX IF NOT EXISTS docker_logs_retention_idx ON docker_logs(checked_ms);

CREATE TABLE IF NOT EXISTS rate_limits (
  bucket TEXT NOT NULL,
  subject TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY(bucket, subject, window_start)
);
CREATE INDEX IF NOT EXISTS rate_limits_expiry_idx ON rate_limits(expires_at);

CREATE TABLE IF NOT EXISTS metadata (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS status_pages (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  url TEXT NOT NULL UNIQUE,
  custom_domain TEXT UNIQUE,
  data TEXT NOT NULL,
  created_ms INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS status_pages_team_idx ON status_pages(team_id, created_ms DESC);
CREATE INDEX IF NOT EXISTS status_pages_domain_idx ON status_pages(custom_domain) WHERE custom_domain IS NOT NULL;
