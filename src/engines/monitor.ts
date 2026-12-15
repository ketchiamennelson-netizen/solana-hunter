import { query } from '../db/pool.js';
import type { ScoredResult } from './pipeline.js';
import { formatAlert, esc } from '../telegram/format.js';
import { createAlert } from '../telegram/sender.js';
import { getSettings } from '../config/settings.js';
import { fmtUsd } from '../lib/util.js';

/**
 * Decide what to alert after a token is scored:
 *  - opportunity alerts (deduplicated per token & classification tier)
 *  - urgent alerts for watched tokens whose risk deteriorates (dev selling, LP pull, distribution, class change)
 * Returns ids of alerts that need delivery.
 */
export async function decideAlerts(r: ScoredResult): Promise<number[]> {
  const s = await getSettings();
  const ids: number[] = [];
  const sec = r.security;
  const w = (await query<any>('SELECT * FROM watchlists WHERE mint=$1 AND active', [r.mint]))[0];
  const sym = esc(r.token?.symbol ?? r.mint.slice(0, 6));
  const hourKey = new Date().toISOString().slice(0, 13);

  if (w) {
    const urgent: string[] = [];
    if (w.last_dev_pct !== null && sec.devPct !== null && w.last_dev_pct - sec.devPct >= 0.5) urgent.push(`Developer selling: holdings ${Number(w.last_dev_pct).toFixed(2)}% → ${sec.devPct.toFixed(2)}%`);
    const liq = r.ctx.market?.liquidityUsd ?? r.ctx.jup?.liquidity ?? null;
    if (w.last_liquidity && liq !== null && liq < w.last_liquidity * 0.7) urgent.push(`Liquidity withdrawn: ${fmtUsd(w.last_liquidity)} → ${fmtUsd(liq)}`);
    if (w.last_top10_pct !== null && sec.top10Pct !== null && w.last_top10_pct - sec.top10Pct >= 5 && (r.ctx.market?.priceChange1h ?? 0) < 0)
      urgent.push(`Large holders distributing: top-10 share ${Number(w.last_top10_pct).toFixed(1)}% → ${sec.top10Pct.toFixed(1)}% while price falls`);
    if (w.last_security && w.last_security !== sec.classification) urgent.push(`Security classification changed: ${w.last_security} → ${sec.classification}`);
    for (const c of sec.critical) urgent.push(`Critical: ${c}`);
    if (urgent.length) {
      const msg = [`<b>SOLANA 100X HUNTER</b>`, '', `🚨 <b>URGENT — ${sym}</b>`, `<i>${new Date().toISOString().replace('T', ' ').slice(0, 19)} UTC</i>`,
        `<code>${r.mint}</code>`, '', ...urgent.map((u) => `• ${esc(u)}`), '',
        `Security: ${sec.classification} · Score: ${r.score.total}/100 · Verdict: ${r.score.verdict}`,
        `<a href="https://dexscreener.com/solana/${r.mint}">DexScreener</a> · <a href="https://rugcheck.xyz/tokens/${r.mint}">RugCheck</a>`].join('\n');
      const kind = w.last_security && w.last_security !== sec.classification ? 'risk_change' : 'urgent';
      const id = await createAlert(r.mint, kind, `urgent:${r.mint}:${urgent.join('|').slice(0, 200)}:${hourKey}`, msg, r.score.total, r.score.verdict);
      if (id) ids.push(id);
    }
    await query(`UPDATE watchlists SET last_security=$2, last_score=$3, last_dev_pct=COALESCE($4,last_dev_pct), last_liquidity=COALESCE($5,last_liquidity), last_top10_pct=COALESCE($6,last_top10_pct),
      active = CASE WHEN added_by='system' AND $2='REJECT' THEN false ELSE active END WHERE mint=$1`,
      [r.mint, sec.classification, r.score.total, sec.devPct, liq, sec.top10Pct]);
  }

  // Opportunity alert: never for REJECT, never below threshold, at most once per classification tier.
  const qualifies = !r.score.securityOverride && r.score.verdict !== 'AVOID' && r.score.total >= s.alertMinScore && !s.alertsPaused;
  if (qualifies) {
    const id = await createAlert(r.mint, 'opportunity', `opp:${r.mint}:${r.score.classification}`, formatAlert(r), r.score.total, r.score.verdict);
    if (id) {
      ids.push(id);
      await query(`UPDATE historical_performance SET cohort='alerted' WHERE mint=$1`, [r.mint]);
    }
  }
  if (!w && !r.score.securityOverride && r.score.total >= 70) {
    await query(`INSERT INTO watchlists (mint, added_by, reason, last_security, last_score, last_dev_pct, last_liquidity, last_top10_pct)
      VALUES ($1,'system',$2,$3,$4,$5,$6,$7) ON CONFLICT (mint) DO NOTHING`,
      [r.mint, r.score.classification, sec.classification, r.score.total, sec.devPct, r.ctx.market?.liquidityUsd ?? r.ctx.jup?.liquidity ?? null, sec.top10Pct]);
  }
  return ids;
}
