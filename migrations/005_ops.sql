-- Spec v2 ops: scan run log (health report, outage warnings) and the manual trade log (SARS, USD + ZAR).
CREATE TABLE IF NOT EXISTS scan_runs (
  id BIGSERIAL PRIMARY KEY,
  ran_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ok BOOLEAN NOT NULL,
  tokens_seen INT,
  analysed INT,
  alerts INT,
  weather TEXT,
  summary TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS scan_runs_ran_at_idx ON scan_runs(ran_at DESC);

-- Trades the user made by hand and logged; this system never trades.
CREATE TABLE IF NOT EXISTS trades (
  id BIGSERIAL PRIMARY KEY,
  traded_at TIMESTAMPTZ NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('buy','sell')),
  symbol TEXT NOT NULL,
  mint TEXT NOT NULL,
  token_amount NUMERIC NOT NULL CHECK (token_amount > 0),
  sol_amount NUMERIC NOT NULL CHECK (sol_amount >= 0),   -- SOL paid (buy) or received (sell), before fees
  fee_sol NUMERIC NOT NULL DEFAULT 0,
  sol_usd NUMERIC,          -- SOL/USD at trade time; NULL = could not be fetched (UNKNOWN, never guessed)
  sol_usd_source TEXT,
  usd_zar NUMERIC,          -- USD/ZAR on trade date; NULL = UNKNOWN
  usd_zar_source TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS trades_time_idx ON trades(traded_at);
