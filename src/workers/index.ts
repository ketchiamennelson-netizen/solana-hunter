import { Worker, type Job, type Processor } from 'bullmq';
import { connection } from '../queue/connection.js';
import { queues, next, enqueueToken, type QueueName, type TokenJob } from '../queue/queues.js';
import { loadCtx, saveCtx, stepMarket, stepSecurity, stepDeveloper, stepSmartMoney, stepScore } from '../engines/pipeline.js';
import { discoverySweep } from '../engines/discovery.js';
import { runNarrativeCycle } from '../engines/narrative.js';
import { reclassifyWallets } from '../engines/smartMoney.js';
import { updatePerformance } from '../engines/performance.js';
import { decideAlerts } from '../engines/monitor.js';
import { deliverAlert } from '../telegram/sender.js';
import { getSettings } from '../config/settings.js';
import { env } from '../config/env.js';
import { query } from '../db/pool.js';
import { flushProviderHealth } from '../lib/health.js';
import { logger } from '../lib/logger.js';

async function heartbeat(worker: string, ok: boolean, err?: string) {
  await query(`INSERT INTO worker_heartbeats (worker, last_beat, processed, failed, last_error) VALUES ($1, now(), $2, $3, $4)
    ON CONFLICT (worker) DO UPDATE SET last_beat=now(), processed=worker_heartbeats.processed+$2, failed=worker_heartbeats.failed+$3,
      last_error=COALESCE($4, worker_heartbeats.last_error)`, [worker, ok ? 1 : 0, ok ? 0 : 1, err ?? null]).catch(() => undefined);
}

const tokenStep = (step: (ctx: any) => Promise<any>, then: QueueName | null): Processor<TokenJob> => async (job) => {
  const ctx = { ...(await loadCtx(job.data.mint)), mint: job.data.mint, monitor: job.data.monitor };
  await step(ctx);
  await saveCtx(ctx);
  if (then) {
    // REJECTed tokens skip straight to scoring (still recorded for performance tracking).
    const target = ctx.security?.classification === 'REJECT' && (then === 'developer' || then === 'smartmoney') ? 'scoring' : then;
    if (job.name === 'market' && !ctx.market && !ctx.jup) return { skipped: 'no market data' };
    await next(target, job.data);
  }
  return { ok: true };
};

const processors: Record<QueueName, { fn: Processor<any>; concurrency: number; limiter?: { max: number; duration: number } }> = {
  discovery: {
    concurrency: 1,
    fn: async (job: Job) => {
      if (job.name === 'monitor') {
        const watched = await query<{ mint: string }>('SELECT mint FROM watchlists WHERE active');
        for (const w of watched) await enqueueToken(w.mint, { monitor: true });
        return { monitored: watched.length };
      }
      const s = await getSettings();
      const r = await discoverySweep(s, env.MAX_CANDIDATES_PER_SWEEP);
      for (const c of r.chosen) await enqueueToken(c.mint);
      return { seen: r.seen, filtered: r.filtered, enqueued: r.chosen.length };
    },
  },
  market: { concurrency: 3, fn: tokenStep(stepMarket, 'security') },
  security: { concurrency: 2, fn: tokenStep(stepSecurity, 'developer'), limiter: { max: 1, duration: 1_100 } },
  developer: { concurrency: 2, fn: tokenStep(stepDeveloper, 'smartmoney') },
  smartmoney: {
    concurrency: 2,
    fn: async (job: Job) => {
      if (job.name === 'reclassify') return reclassifyWallets();
      return tokenStep(stepSmartMoney, 'scoring')(job, undefined as any);
    },
  },
  narrative: { concurrency: 1, fn: async () => runNarrativeCycle() },
  scoring: {
    concurrency: 2,
    fn: async (job: Job<TokenJob>) => {
      const ctx = { ...(await loadCtx(job.data.mint)), mint: job.data.mint };
      const r = await stepScore(ctx);
      const ids = await decideAlerts(r);
      for (const id of ids) await queues.alerts.add('send', { id }, { jobId: `alert-${id}`, priority: 1 });
      return { score: r.score.total, security: r.security.classification, alerts: ids.length };
    },
  },
  alerts: { concurrency: 1, fn: async (job: Job<{ id: number }>) => deliverAlert(job.data.id), limiter: { max: 1, duration: 1_500 } },
  performance: {
    concurrency: 1,
    fn: async () => { const r = await updatePerformance(); await flushProviderHealth(); return r; },
  },
};

export async function startWorkers() {
  const workers: Worker[] = [];
  for (const [name, p] of Object.entries(processors) as [QueueName, (typeof processors)[QueueName]][]) {
    const w = new Worker(name, p.fn, { connection: connection(), concurrency: p.concurrency, limiter: p.limiter });
    w.on('completed', () => heartbeat(name, true));
    w.on('failed', (job, err) => { logger.warn({ queue: name, mint: job?.data?.mint, err: err.message }, 'job failed'); heartbeat(name, false, err.message.slice(0, 300)); });
    w.on('error', (err) => logger.error({ queue: name, err: err.message }, 'worker error'));
    workers.push(w);
  }
  await scheduleRepeatables();
  setInterval(() => flushProviderHealth(), 60_000).unref();
  logger.info({ queues: workers.length }, 'workers started');
  return workers;
}

async function scheduleRepeatables() {
  await queues.discovery.upsertJobScheduler('discovery-sweep', { every: env.DISCOVERY_INTERVAL_SEC * 1000 }, { name: 'sweep' });
  await queues.discovery.upsertJobScheduler('watchlist-monitor', { every: env.MONITOR_INTERVAL_SEC * 1000 }, { name: 'monitor' });
  await queues.narrative.upsertJobScheduler('narrative-cycle', { every: env.NARRATIVE_INTERVAL_MIN * 60_000 }, { name: 'cycle' });
  await queues.performance.upsertJobScheduler('performance-update', { every: 5 * 60_000 }, { name: 'update' });
  await queues.smartmoney.upsertJobScheduler('wallet-reclassify', { every: 30 * 60_000 }, { name: 'reclassify' });
}
