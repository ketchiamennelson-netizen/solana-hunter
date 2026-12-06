import { migrate } from './db/migrate.js';
import { startWorkers } from './workers/index.js';
import { startBot } from './telegram/bot.js';
import { startDashboard } from './dashboard/server.js';
import { capabilities } from './config/env.js';
import { logger } from './lib/logger.js';
import { pool } from './db/pool.js';

/**
 * Process roles: `all` (default; single-service deploy), `worker`, `bot`, `dashboard`.
 * The system never signs transactions, never holds keys and never trades.
 */
async function main() {
  const role = process.argv[2] ?? 'all';
  await migrate();
  logger.info({ role, capabilities }, 'SOLANA 100X HUNTER starting (research & alerts only — no trading)');
  const missing = Object.entries(capabilities).filter(([, v]) => !v).map(([k]) => k);
  if (missing.length) logger.warn({ missing }, 'optional integrations not configured — related data will be marked UNAVAILABLE');

  const closers: (() => Promise<unknown>)[] = [];
  if (role === 'all' || role === 'worker') { const ws = await startWorkers(); closers.push(() => Promise.all(ws.map((w) => w.close()))); }
  if (role === 'all' || role === 'bot') {
    if (capabilities.telegram) { const bot = await startBot(); closers.push(() => bot.stop()); }
    else logger.warn('Telegram not configured: alerts are stored in the database (dry-run) until TELEGRAM_BOT_TOKEN and TELEGRAM_ALLOWED_USER_ID are set');
  }
  if (role === 'all' || role === 'dashboard') { const srv = startDashboard(); closers.push(() => new Promise((r) => srv.close(r))); }

  const shutdown = async (sig: string) => {
    logger.info({ sig }, 'shutting down gracefully');
    await Promise.allSettled(closers.map((c) => c()));
    await pool.end().catch(() => undefined);
    process.exit(0);
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('unhandledRejection', (e) => logger.error({ err: String(e) }, 'unhandled rejection'));
}

main().catch((e) => { logger.fatal({ err: e.message }, 'fatal startup error'); process.exit(1); });
