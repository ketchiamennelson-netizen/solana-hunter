-- Alert de-duplication that survives temporary hosts (GitHub Actions): one row per alert key ever sent.
CREATE TABLE IF NOT EXISTS sent_alert_keys (
  key TEXT PRIMARY KEY,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
