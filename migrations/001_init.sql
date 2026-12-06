-- SOLANA 100X HUNTER schema. All timestamps are UTC (timestamptz).

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS tokens (
  mint TEXT PRIMARY KEY,
  name TEXT,
  symbol TEXT,
  decimals INT,
  token_program TEXT,
  launchpad TEXT,
  creator TEXT,
  description TEXT,
  twitter_url TEXT,
  website_url TEXT,
  telegram_url TEXT,
  launched_at TIMESTAMPTZ,           -- first pool / creation time (verified from provider)
  discovered_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  discovery_sources TEXT[] NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'new', -- new | analysed | filtered | rejected | qualified | watch | dead
  status_reason TEXT,
  last_analysed_at TIMESTAMPTZ,
  latest_score NUMERIC,
  latest_security TEXT,
  narrative_id INT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS tokens_status_idx ON tokens(status);
CREATE INDEX IF NOT EXISTS tokens_score_idx ON tokens(latest_score DESC NULLS LAST);
CREATE INDEX IF NOT EXISTS tokens_creator_idx ON tokens(creator);

CREATE TABLE IF NOT EXISTS token_snapshots (
  id BIGSERIAL PRIMARY KEY,
  mint TEXT NOT NULL REFERENCES tokens(mint) ON DELETE CASCADE,
  taken_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  price_usd NUMERIC,
  market_cap NUMERIC,
  fdv NUMERIC,
  liquidity_usd NUMERIC,
  volume_5m NUMERIC, volume_1h NUMERIC, volume_6h NUMERIC, volume_24h NUMERIC,
  buys_1h INT, sells_1h INT, buys_24h INT, sells_24h INT,
  price_change_1h NUMERIC, price_change_24h NUMERIC,
  holder_count INT,
  holder_change_1h NUMERIC,
  traders_1h INT,
  organic_buyers_1h INT,
  organic_volume_ratio_1h NUMERIC,   -- organic (non-bot) volume / total volume, from Jupiter
  net_buyers_1h INT,
  organic_score NUMERIC,
  top10_pct NUMERIC,
  dev_pct NUMERIC,
  source TEXT
);
CREATE INDEX IF NOT EXISTS token_snapshots_mint_time_idx ON token_snapshots(mint, taken_at DESC);

CREATE TABLE IF NOT EXISTS liquidity_pools (
  pool_address TEXT PRIMARY KEY,
  mint TEXT NOT NULL REFERENCES tokens(mint) ON DELETE CASCADE,
  dex TEXT,
  quote_symbol TEXT,
  quote_mint TEXT,
  liquidity_usd NUMERIC,
  lp_locked_pct NUMERIC,
  lp_locked_usd NUMERIC,
  created_at TIMESTAMPTZ,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS liquidity_pools_mint_idx ON liquidity_pools(mint);

CREATE TABLE IF NOT EXISTS security_reports (
  id BIGSERIAL PRIMARY KEY,
  mint TEXT NOT NULL REFERENCES tokens(mint) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  classification TEXT NOT NULL,         -- PASS | WARNING | REJECT
  mint_authority TEXT,                  -- 'revoked' | address | 'UNKNOWN'
  freeze_authority TEXT,
  token_program TEXT,
  extensions JSONB,
  transfer_fee_pct NUMERIC,
  lp_locked_pct NUMERIC,
  top10_pct NUMERIC,
  top20_pct NUMERIC,
  top_holder_pct NUMERIC,
  dev_pct NUMERIC,
  insider_pct NUMERIC,
  insider_networks INT,
  rugcheck_score NUMERIC,
  critical_issues JSONB NOT NULL DEFAULT '[]',
  warnings JSONB NOT NULL DEFAULT '[]',
  unknowns JSONB NOT NULL DEFAULT '[]',
  checks_completed JSONB NOT NULL DEFAULT '{}',
  raw JSONB
);
CREATE INDEX IF NOT EXISTS security_reports_mint_idx ON security_reports(mint, created_at DESC);

CREATE TABLE IF NOT EXISTS developer_wallets (
  address TEXT PRIMARY KEY,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  tokens_launched INT,               -- from provider (e.g. Jupiter devMints) where available
  tokens_seen INT NOT NULL DEFAULT 0, -- tokens by this dev observed by this system
  rugged_tokens INT NOT NULL DEFAULT 0,
  rug_history_flag BOOLEAN,          -- RugCheck "creator history of rugged tokens"
  funding_source TEXT,
  funding_checked_at TIMESTAMPTZ,
  risk_level TEXT,                   -- low | medium | high | critical | unknown
  notes JSONB NOT NULL DEFAULT '[]',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS tracked_wallets (
  address TEXT PRIMARY KEY,
  label TEXT,
  classification TEXT NOT NULL DEFAULT 'UNCLASSIFIED',
  -- VERIFIED_PERFORMER | EARLY_ENTRY_SPECIALIST | HIGH_RISK_SPECULATOR | POTENTIAL_INSIDER | DEVELOPER_LINKED | UNCLASSIFIED
  source TEXT NOT NULL DEFAULT 'auto',  -- auto | manual
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  early_entries INT NOT NULL DEFAULT 0,
  tokens_observed INT NOT NULL DEFAULT 0,
  winners INT NOT NULL DEFAULT 0,
  losers INT NOT NULL DEFAULT 0,
  insider_flags INT NOT NULL DEFAULT 0,
  funding_source TEXT,
  cluster_id TEXT,
  notes JSONB NOT NULL DEFAULT '[]',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Position observations: holdings of a wallet in a token at a point in time (from holder lists),
-- plus swaps where a transaction-history provider is configured.
CREATE TABLE IF NOT EXISTS wallet_transactions (
  id BIGSERIAL PRIMARY KEY,
  wallet TEXT NOT NULL,
  mint TEXT NOT NULL,
  observed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  kind TEXT NOT NULL,          -- holding_snapshot | buy | sell | transfer
  token_amount NUMERIC,
  pct_supply NUMERIC,
  usd_value NUMERIC,
  market_cap_at NUMERIC,
  signature TEXT,
  source TEXT
);
CREATE INDEX IF NOT EXISTS wallet_tx_wallet_idx ON wallet_transactions(wallet, observed_at DESC);
CREATE INDEX IF NOT EXISTS wallet_tx_mint_idx ON wallet_transactions(mint, observed_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS wallet_tx_sig_idx ON wallet_transactions(signature, wallet, mint) WHERE signature IS NOT NULL;

CREATE TABLE IF NOT EXISTS wallet_performance (
  wallet TEXT NOT NULL,
  mint TEXT NOT NULL,
  first_seen_at TIMESTAMPTZ NOT NULL,
  entry_market_cap NUMERIC,
  last_market_cap NUMERIC,
  exit_market_cap NUMERIC,      -- set when the wallet is observed to have exited
  peak_market_cap NUMERIC,
  entry_pct_supply NUMERIC,
  last_pct_supply NUMERIC,
  status TEXT NOT NULL DEFAULT 'holding', -- holding | reduced | exited
  realised_multiple NUMERIC,
  unrealised_multiple NUMERIC,
  holding_minutes NUMERIC,
  is_early BOOLEAN NOT NULL DEFAULT false,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (wallet, mint)
);

CREATE TABLE IF NOT EXISTS narratives (
  id SERIAL PRIMARY KEY,
  slug TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  keywords TEXT[] NOT NULL DEFAULT '{}',
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  stage TEXT NOT NULL DEFAULT 'BRAND_NEW',
  token_count INT NOT NULL DEFAULT 0,
  token_count_prev INT NOT NULL DEFAULT 0,
  total_volume_24h NUMERIC,
  leader_mint TEXT,
  leader_share NUMERIC,                 -- share of narrative volume captured by top token
  catalyst TEXT,
  catalyst_verified BOOLEAN NOT NULL DEFAULT false,
  outside_crypto BOOLEAN,
  social_mentions INT,
  social_mentions_prev INT,
  social_unique_authors INT,
  social_engagement NUMERIC,
  social_source TEXT,                   -- x | none
  freshness_score NUMERIC,
  strength_score NUMERIC,
  evidence JSONB NOT NULL DEFAULT '{}',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS narrative_tokens (
  narrative_id INT NOT NULL REFERENCES narratives(id) ON DELETE CASCADE,
  mint TEXT NOT NULL REFERENCES tokens(mint) ON DELETE CASCADE,
  added_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (narrative_id, mint)
);

CREATE TABLE IF NOT EXISTS social_signals (
  id BIGSERIAL PRIMARY KEY,
  mint TEXT REFERENCES tokens(mint) ON DELETE CASCADE,
  narrative_id INT REFERENCES narratives(id) ON DELETE CASCADE,
  source TEXT NOT NULL,          -- x | dexscreener_boost | dexscreener_profile | jupiter_organic
  collected_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  query TEXT,
  mentions INT,
  unique_authors INT,
  engagement NUMERIC,
  notable_authors INT,
  bot_suspect_ratio NUMERIC,
  paid_promotion BOOLEAN,
  value NUMERIC,
  raw JSONB
);
CREATE INDEX IF NOT EXISTS social_signals_mint_idx ON social_signals(mint, collected_at DESC);

CREATE TABLE IF NOT EXISTS opportunity_scores (
  id BIGSERIAL PRIMARY KEY,
  mint TEXT NOT NULL REFERENCES tokens(mint) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  total NUMERIC NOT NULL,
  narrative NUMERIC, community NUMERIC, smart_money NUMERIC, security NUMERIC,
  liquidity NUMERIC, distribution NUMERIC, momentum NUMERIC, timing NUMERIC,
  classification TEXT NOT NULL,
  verdict TEXT NOT NULL,
  security_classification TEXT NOT NULL,
  confidence TEXT NOT NULL,           -- LOW | MEDIUM | HIGH
  explanation JSONB NOT NULL,
  upside JSONB,
  passed_filters BOOLEAN,
  filter_misses JSONB
);
CREATE INDEX IF NOT EXISTS opportunity_scores_mint_idx ON opportunity_scores(mint, created_at DESC);

CREATE TABLE IF NOT EXISTS alerts (
  id BIGSERIAL PRIMARY KEY,
  mint TEXT NOT NULL REFERENCES tokens(mint) ON DELETE CASCADE,
  kind TEXT NOT NULL,          -- opportunity | urgent | risk_change
  dedupe_key TEXT UNIQUE NOT NULL,
  score NUMERIC,
  verdict TEXT,
  message TEXT NOT NULL,
  sent BOOLEAN NOT NULL DEFAULT false,
  sent_at TIMESTAMPTZ,
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS alerts_created_idx ON alerts(created_at DESC);

CREATE TABLE IF NOT EXISTS watchlists (
  mint TEXT PRIMARY KEY REFERENCES tokens(mint) ON DELETE CASCADE,
  added_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  added_by TEXT NOT NULL DEFAULT 'system', -- system | user
  reason TEXT,
  active BOOLEAN NOT NULL DEFAULT true,
  last_security TEXT,
  last_score NUMERIC,
  last_dev_pct NUMERIC,
  last_liquidity NUMERIC,
  last_top10_pct NUMERIC
);

-- Paper-tracking cohort: every token that reached scoring (qualified AND rejected), measured forward only.
CREATE TABLE IF NOT EXISTS historical_performance (
  mint TEXT PRIMARY KEY REFERENCES tokens(mint) ON DELETE CASCADE,
  cohort TEXT NOT NULL,              -- alerted | qualified_no_alert | rejected_security | rejected_score
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  score NUMERIC,
  security_classification TEXT,
  verdict TEXT,
  narrative_slug TEXT,
  entry_price NUMERIC,
  entry_mcap NUMERIC,
  entry_liquidity NUMERIC,
  price_1h NUMERIC, price_6h NUMERIC, price_24h NUMERIC, price_7d NUMERIC, price_30d NUMERIC,
  ret_1h NUMERIC, ret_6h NUMERIC, ret_24h NUMERIC, ret_7d NUMERIC, ret_30d NUMERIC,
  exec_ret_24h NUMERIC, exec_ret_7d NUMERIC,  -- liquidity-adjusted executable return for a $50 position
  peak_price NUMERIC,
  min_price NUMERIC,
  max_drawdown_pct NUMERIC,
  rugged BOOLEAN NOT NULL DEFAULT false,
  rugged_at TIMESTAMPTZ,
  last_checked_at TIMESTAMPTZ,
  complete BOOLEAN NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS historical_perf_cohort_idx ON historical_performance(cohort);

CREATE TABLE IF NOT EXISTS provider_health (
  provider TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  success_count BIGINT NOT NULL DEFAULT 0,
  failure_count BIGINT NOT NULL DEFAULT 0,
  avg_latency_ms INT,
  last_error TEXT,
  last_success_at TIMESTAMPTZ,
  last_failure_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS worker_heartbeats (
  worker TEXT PRIMARY KEY,
  last_beat TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed BIGINT NOT NULL DEFAULT 0,
  failed BIGINT NOT NULL DEFAULT 0,
  last_error TEXT
);
