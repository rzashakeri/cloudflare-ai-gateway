-- Usage logs, best-effort only. The Worker must never fail a request
-- because logging failed, so /api/usage tolerates a missing/empty table.
CREATE TABLE IF NOT EXISTS usage_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  status INTEGER NOT NULL,
  latency_ms INTEGER,
  tokens_in INTEGER,
  tokens_out INTEGER,
  error TEXT
);
CREATE INDEX IF NOT EXISTS idx_usage_created_at ON usage_logs (created_at DESC);
