CREATE TABLE IF NOT EXISTS status_page_subscribers (
  id TEXT PRIMARY KEY,
  status_page_id TEXT NOT NULL REFERENCES status_pages(id) ON DELETE CASCADE,
  team_id TEXT NOT NULL,
  email TEXT NOT NULL COLLATE NOCASE,
  confirmed_at TEXT,
  confirm_sent_ms INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(status_page_id, email)
);
CREATE INDEX IF NOT EXISTS status_page_subscribers_delivery_idx ON status_page_subscribers(status_page_id, id) WHERE confirmed_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS status_page_subscribers_pending_idx ON status_page_subscribers(confirm_sent_ms) WHERE confirmed_at IS NULL;

-- One row per status page and event; `cursor` lets the cron send small batches within Free-plan limits.
CREATE TABLE IF NOT EXISTS subscriber_deliveries (
  id TEXT PRIMARY KEY,
  status_page_id TEXT NOT NULL REFERENCES status_pages(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  payload TEXT NOT NULL,
  cursor TEXT NOT NULL DEFAULT '',
  created_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS subscriber_deliveries_order_idx ON subscriber_deliveries(created_ms);
