/**
 * Live integration run against real data (no Redis workers required):
 *   npm run scan:once            -> discovery sweep + full analysis of top candidates
 *   npm run scan:once -- <MINT>  -> full analysis of one token
 * Prints the Telegram-formatted report. Sends nothing unless Telegram is configured.
 */
import { migrate } from '../src/db/migrate.js';
import { discoverySweep } from '../src/engines/discovery.js';
import { analyzeNow } from '../src/engines/pipeline.js';
import { runNarrativeCycle } from '../src/engines/narrative.js';
import { getSettings } from '../src/config/settings.js';
import { formatAlert } from '../src/telegram/format.js';
import { flushProviderHealth } from '../src/lib/health.js';
import { pool } from '../src/db/pool.js';
import { updatePerformance } from '../src/engines/performance.js';
import { redis } from '../src/queue/connection.js';

const strip = (s: string) => s.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

await migrate();
const target = process.argv[2];
let mints: string[];
if (target) mints = [target];
else {
  const s = await getSettings();
  const r = await discoverySweep(s, Number(process.env.SCAN_LIMIT ?? 5));
  console.log(`Discovery: ${r.seen} tokens seen, ${r.filtered} filtered out, ${r.chosen.length} candidates analysed`);
  mints = r.chosen.map((c) => c.mint);
  const n = await runNarrativeCycle();
  console.log(`Narratives: ${n.narratives} clusters via ${n.method}`);
}
for (const m of mints) {
  const r = await analyzeNow(m);
  console.log('\n' + '='.repeat(80) + '\n' + strip(formatAlert(r)));
}
// Outcome tracking (spec v2 §10): measure earlier scored tokens at their due checkpoints.
if (!target) {
  try { const u = await updatePerformance(); console.log(`Outcome tracking: ${u.updated} tokens re-measured`); }
  catch (e) { console.log(`Outcome tracking: FAILED (${(e as Error).message})`); }
}
await flushProviderHealth();
await pool.end();
redis.disconnect();
