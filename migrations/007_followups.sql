-- Coins the user was messaged about: price when messaged, what happened after, and which follow-ups were already sent.
CREATE TABLE IF NOT EXISTS sent_coins (
  mint TEXT PRIMARY KEY,
  chain TEXT NOT NULL,
  symbol TEXT NOT NULL,
  sent_at TIMESTAMPTZ NOT NULL,
  price NUMERIC, liquidity NUMERIC,       -- live values within minutes of the message
  max_multiple NUMERIC,                    -- highest seen at any check, so a floor
  ret_24h NUMERIC, ret_7d NUMERIC,         -- only filled when measured on time; NULL = UNKNOWN
  empty_checks INT NOT NULL DEFAULT 0,     -- checks in a row where DexScreener answered but listed no pool
  dangers TEXT,                            -- safety warnings already known when messaged (JSON list); NULL = check failed
  last_safety_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS sent_coin_events (
  mint TEXT NOT NULL, event TEXT NOT NULL, sent_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (mint, event)
);
CREATE TABLE IF NOT EXISTS weekly_reports (day DATE PRIMARY KEY, sent_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS daily_picks (day DATE PRIMARY KEY, mint TEXT, sent_at TIMESTAMPTZ NOT NULL DEFAULT now()); -- mint NULL = nothing suitable
