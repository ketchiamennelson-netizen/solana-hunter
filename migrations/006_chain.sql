-- Multi-chain (21 Dec): Base and BNB Chain alongside Solana. Existing rows are Solana.
ALTER TABLE tokens ADD COLUMN IF NOT EXISTS chain TEXT NOT NULL DEFAULT 'solana';
ALTER TABLE historical_performance ADD COLUMN IF NOT EXISTS chain TEXT NOT NULL DEFAULT 'solana';
CREATE INDEX IF NOT EXISTS tokens_chain_idx ON tokens(chain);
