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
import { pool, query } from '../src/db/pool.js';
import { updatePerformance } from '../src/engines/performance.js';
import { reclassifyWallets } from '../src/engines/smartMoney.js';
import { redis } from '../src/queue/connection.js';
import { evmScan, formatEvmReport } from '../src/engines/evmScan.js';
import { isEvmChain } from '../src/providers/evm.js';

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
// Base and BNB Chain (user choice, 21 Dec). One chain failing never stops the others.
if (!target) {
  const s = await getSettings();
  for (const chain of (process.env.EVM_CHAINS ?? 'base,bsc').split(',').map((c) => c.trim()).filter(isEvmChain)) {
    try {
      const r = await evmScan(chain, s, Number(process.env.EVM_SCAN_LIMIT ?? 3));
      console.log(`EVM discovery ${chain}: ${r.seen} tokens seen, ${r.filtered} filtered out, ${r.results.length} candidates analysed`);
      for (const x of r.results) console.log('\n' + '='.repeat(80) + '\n' + formatEvmReport(x));
    } catch (e) { console.log(`EVM discovery ${chain}: FAILED (${(e as Error).message})`); }
  }
}
// Everything the alert filter needs is printed by here; what follows is bookkeeping. If that runs out of time, coin
// messages must still go out (hourly-check.sh looks for this line).
if (!target) console.log('\nCoin analysis: complete');
// Outcome tracking (spec v2 §10): measure earlier scored tokens at their due checkpoints.
if (!target) {
  try { const u = await updatePerformance(); console.log(`Outcome tracking: ${u.updated} tokens re-measured`); }
  catch (e) { console.log(`Outcome tracking: FAILED (${(e as Error).message})`); }
  // Smart-money grading from those outcomes (was only run by the long-lived worker, so never ran in one-shot scans).
  try {
    const w = await reclassifyWallets();
    const v = (await query<{ c: string; n: number }>(`SELECT classification c, count(*)::int n FROM tracked_wallets
      WHERE classification IN ('VERIFIED_PERFORMER','EARLY_ENTRY_SPECIALIST') GROUP BY 1`));
    console.log(`Wallet grading: ${w.wallets} wallets checked, ${w.changed} changed, proven: ${v.map((r) => `${r.c}=${r.n}`).join(' ') || 'none yet'}`);
  } catch (e) { console.log(`Wallet grading: FAILED (${(e as Error).message})`); }
}
await flushProviderHealth();
await pool.end();
redis.disconnect();
