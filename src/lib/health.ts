import { query } from '../db/pool.js';
import { logger } from './logger.js';

interface Stat { ok: number; fail: number; latencySum: number; lastError?: string; lastOk?: Date; lastFail?: Date }
const stats = new Map<string, Stat>();

export function recordProviderResult(provider: string, ok: boolean, latencyMs: number, error?: string) {
  const s = stats.get(provider) ?? { ok: 0, fail: 0, latencySum: 0 };
  if (ok) { s.ok++; s.latencySum += latencyMs; s.lastOk = new Date(); }
  else { s.fail++; s.lastError = error; s.lastFail = new Date(); }
  stats.set(provider, s);
}

/** Flush in-memory counters into provider_health (called periodically). */
export async function flushProviderHealth() {
  for (const [provider, s] of stats) {
    const total = s.ok + s.fail;
    if (!total) continue;
    const status = s.fail === 0 ? 'healthy' : s.ok === 0 ? 'down' : s.fail / total > 0.3 ? 'degraded' : 'healthy';
    try {
      await query(
        `INSERT INTO provider_health (provider, status, success_count, failure_count, avg_latency_ms, last_error, last_success_at, last_failure_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,now())
         ON CONFLICT (provider) DO UPDATE SET status=EXCLUDED.status,
           success_count=provider_health.success_count+EXCLUDED.success_count,
           failure_count=provider_health.failure_count+EXCLUDED.failure_count,
           avg_latency_ms=EXCLUDED.avg_latency_ms,
           last_error=COALESCE(EXCLUDED.last_error, provider_health.last_error),
           last_success_at=COALESCE(EXCLUDED.last_success_at, provider_health.last_success_at),
           last_failure_at=COALESCE(EXCLUDED.last_failure_at, provider_health.last_failure_at),
           updated_at=now()`,
        [provider, status, s.ok, s.fail, s.ok ? Math.round(s.latencySum / s.ok) : null, s.lastError ?? null, s.lastOk ?? null, s.lastFail ?? null],
      );
      stats.delete(provider);
    } catch (e) {
      logger.warn({ err: (e as Error).message }, 'failed to flush provider health');
    }
  }
}
