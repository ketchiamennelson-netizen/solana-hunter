import { logger, scrubSecrets } from './logger.js';
import { sleep } from './util.js';
import { recordProviderResult } from './health.js';

interface ProviderLimits { rps: number; burst?: number }

class TokenBucket {
  private tokens: number;
  private last = Date.now();
  constructor(private rps: number, private burst: number) { this.tokens = burst; }
  async take(): Promise<void> {
    for (;;) {
      const now = Date.now();
      this.tokens = Math.min(this.burst, this.tokens + ((now - this.last) / 1000) * this.rps);
      this.last = now;
      if (this.tokens >= 1) { this.tokens -= 1; return; }
      await sleep(Math.ceil(((1 - this.tokens) / this.rps) * 1000));
    }
  }
}

/** Circuit breaker: after N consecutive failures, short-circuit calls for a cool-down so one dead provider can't stall the system. */
class Breaker {
  failures = 0;
  openUntil = 0;
  constructor(private threshold = 5, private coolMs = 60_000) {}
  canPass() { return Date.now() >= this.openUntil; }
  success() { this.failures = 0; }
  failure() { if (++this.failures >= this.threshold) { this.openUntil = Date.now() + this.coolMs; this.failures = 0; } }
}

export class ProviderUnavailableError extends Error {
  constructor(public provider: string, msg: string) { super(`[${provider}] ${msg}`); }
}

const buckets = new Map<string, TokenBucket>();
const breakers = new Map<string, Breaker>();

export function registerProvider(name: string, limits: ProviderLimits) {
  buckets.set(name, new TokenBucket(limits.rps, limits.burst ?? Math.max(1, Math.ceil(limits.rps))));
  breakers.set(name, new Breaker());
}

export interface RequestOpts {
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs?: number;
  retries?: number;
  /** status codes that mean "no data" rather than failure */
  okStatuses?: number[];
}

/** Rate-limited, retrying, health-tracked JSON request. Throws ProviderUnavailableError on persistent failure. */
export async function requestJson<T>(provider: string, url: string, opts: RequestOpts = {}): Promise<T | null> {
  const bucket = buckets.get(provider);
  const breaker = breakers.get(provider);
  if (!bucket || !breaker) throw new Error(`Provider ${provider} not registered`);
  if (!breaker.canPass()) throw new ProviderUnavailableError(provider, 'circuit open (recent repeated failures)');

  const retries = opts.retries ?? 3;
  let lastErr = '';
  for (let attempt = 0; attempt <= retries; attempt++) {
    await bucket.take();
    const started = Date.now();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 15_000);
    try {
      const res = await fetch(url, {
        method: opts.method ?? 'GET',
        headers: { accept: 'application/json', ...(opts.body ? { 'content-type': 'application/json' } : {}), ...opts.headers },
        body: opts.body ? JSON.stringify(opts.body) : undefined,
        signal: ctrl.signal,
      });
      const latency = Date.now() - started;
      if (res.ok) {
        const text = await res.text();
        breaker.success();
        recordProviderResult(provider, true, latency);
        return text ? (JSON.parse(text) as T) : null;
      }
      if (opts.okStatuses?.includes(res.status)) {
        breaker.success();
        recordProviderResult(provider, true, latency);
        return null;
      }
      lastErr = `HTTP ${res.status}`;
      if (res.status === 429 || res.status >= 500) {
        const ra = Number(res.headers.get('retry-after'));
        await sleep(Number.isFinite(ra) && ra > 0 ? ra * 1000 : 500 * 2 ** attempt + Math.random() * 300);
        continue;
      }
      // 4xx other than 429: not retryable
      recordProviderResult(provider, false, latency, lastErr);
      breaker.failure();
      throw new ProviderUnavailableError(provider, lastErr);
    } catch (e) {
      if (e instanceof ProviderUnavailableError) throw e;
      lastErr = scrubSecrets((e as Error).message);
      await sleep(500 * 2 ** attempt);
    } finally {
      clearTimeout(timer);
    }
  }
  recordProviderResult(provider, false, 0, lastErr);
  breaker.failure();
  logger.warn({ provider, err: lastErr }, 'provider request failed after retries');
  throw new ProviderUnavailableError(provider, lastErr);
}

/** Run a provider call, returning null (UNKNOWN) instead of throwing. */
export async function safe<T>(fn: () => Promise<T>, label: string): Promise<T | null> {
  try { return await fn(); } catch (e) {
    logger.debug({ label, err: scrubSecrets((e as Error).message) }, 'safe call returned unknown');
    return null;
  }
}
