import { query } from '../db/pool.js';

/** Runtime-adjustable thresholds (editable via Telegram /settings). Starting points, not truth. */
export interface Settings {
  minAgeMin: number;
  maxAgeHours: number;
  minMcap: number;
  maxMcap: number;
  minLiquidity: number;
  minVol1h: number;
  minVol24h: number;
  alertMinScore: number;     // min opportunity score to push an alert
  exceptionTolerance: number; // how many soft filters may be missed and still be analysed
  feePct: number;            // assumed round-trip fee per side (pool + priority + platform), percent
  alertsPaused: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  minAgeMin: 15,
  maxAgeHours: 72,
  minMcap: 30_000,
  maxMcap: 750_000,
  minLiquidity: 15_000,
  minVol1h: 5_000,
  minVol24h: 20_000,
  alertMinScore: 75,
  exceptionTolerance: 1,
  feePct: 1.0,
  alertsPaused: false,
};

export const SETTING_KEYS = Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[];

let cache: { at: number; value: Settings } | null = null;

export async function getSettings(): Promise<Settings> {
  if (cache && Date.now() - cache.at < 15_000) return cache.value;
  const rows = await query<{ key: string; value: unknown }>('SELECT key, value FROM app_settings');
  const merged: Record<string, unknown> = { ...DEFAULT_SETTINGS };
  for (const r of rows) if (r.key in DEFAULT_SETTINGS) merged[r.key] = r.value;
  cache = { at: Date.now(), value: merged as unknown as Settings };
  return cache.value;
}

export async function updateSetting(key: keyof Settings, raw: string): Promise<Settings> {
  const current = DEFAULT_SETTINGS[key];
  let value: unknown;
  if (typeof current === 'boolean') value = ['1', 'true', 'on', 'yes'].includes(raw.toLowerCase());
  else {
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0) throw new Error(`Invalid number for ${key}: ${raw}`);
    value = n;
  }
  await query(
    `INSERT INTO app_settings (key, value, updated_at) VALUES ($1, $2::jsonb, now())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [key, JSON.stringify(value)],
  );
  cache = null;
  return getSettings();
}
