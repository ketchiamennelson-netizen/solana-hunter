-- Spec v2 score components (security is a gate, not points). Old rows keep score_version 1.
ALTER TABLE opportunity_scores ADD COLUMN IF NOT EXISTS score_version INT NOT NULL DEFAULT 1;
ALTER TABLE opportunity_scores ADD COLUMN IF NOT EXISTS on_chain NUMERIC;
ALTER TABLE opportunity_scores ADD COLUMN IF NOT EXISTS volume_accel NUMERIC;
ALTER TABLE opportunity_scores ADD COLUMN IF NOT EXISTS holders NUMERIC;
ALTER TABLE opportunity_scores ADD COLUMN IF NOT EXISTS social NUMERIC;
ALTER TABLE opportunity_scores ADD COLUMN IF NOT EXISTS technical NUMERIC;
ALTER TABLE historical_performance ADD COLUMN IF NOT EXISTS score_version INT NOT NULL DEFAULT 1;
