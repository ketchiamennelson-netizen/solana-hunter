import { Queue, type JobsOptions } from 'bullmq';
import { connection } from './connection.js';

export const QUEUE_NAMES = ['discovery', 'market', 'security', 'developer', 'smartmoney', 'narrative', 'scoring', 'alerts', 'performance'] as const;
export type QueueName = (typeof QUEUE_NAMES)[number];

const defaults: JobsOptions = {
  attempts: 4,
  backoff: { type: 'exponential', delay: 5_000 },
  removeOnComplete: true, // required so per-mint jobIds can be re-queued (monitoring); history lives in Postgres
  removeOnFail: true,     // failures are logged + counted in worker_heartbeats
};

const conn = connection();
export const queues = Object.fromEntries(QUEUE_NAMES.map((n) => [n, new Queue(n, { connection: conn, defaultJobOptions: defaults })])) as Record<QueueName, Queue>;

export interface TokenJob { mint: string; monitor?: boolean; manual?: boolean }

/** Enqueue a token into the pipeline. jobId = mint prevents duplicate concurrent analyses. Lower priority number = sooner. */
export async function enqueueToken(mint: string, opts: { monitor?: boolean; manual?: boolean } = {}) {
  const priority = opts.manual ? 1 : opts.monitor ? 2 : 5;
  await queues.market.add('market', { mint, ...opts } satisfies TokenJob, { jobId: `market-${mint}`, priority });
}

export async function next(q: QueueName, data: TokenJob) {
  const priority = data.manual ? 1 : data.monitor ? 2 : 5;
  await queues[q].add(q, data, { jobId: `${q}-${data.mint}`, priority });
}
