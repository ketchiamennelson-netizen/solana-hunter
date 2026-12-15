-- Checkpoints that were not measured on time are recorded as missed instead of being filled with a late price
-- (a late price would leak later information into the "1h" or "6h" result).
ALTER TABLE historical_performance ADD COLUMN IF NOT EXISTS missed_checkpoints TEXT[] NOT NULL DEFAULT '{}';
