import { query } from '../db/pool.js';
import { dexscreener, aggregatePairs } from '../providers/dexscreener.js';
import { safe } from '../lib/http.js';
import { median, mapLimit } from '../lib/util.js';
import { logger } from '../lib/logger.js';

export const CHECKPOINTS = [
  { col: '1h', ms: 3_600_000 }, { col: '6h', ms: 6 * 3_600_000 }, { col: '24h', ms: 24 * 3_600_000 },
  { col: '7d', ms: 7 * 86_400_000 }, { col: '30d', ms: 30 * 86_400_000 },
] as const;

/** Liquidity-adjusted exit value for a $50 position bought at entry (CPAMM, both sides' slippage, 1% fee/side). */
export function executableReturn(entryLiq: number | null, exitLiq: number | null, multiple: number, invest = 50, feePct = 1): number | null {
  if (!entryLiq || !exitLiq || entryLiq <= 0) return null;
  const fee = feePct / 100;
  const Qin = entryLiq / 2, Qout = exitLiq / 2;
  const net = invest * (1 - fee);
  const spot = net * (1 - net / (Qin + net)) * multiple;
  const received = (spot * Qout) / (Qout + spot) * (1 - fee);
  return (received / invest - 1) * 100;
}

/**
 * True when a checkpoint is due and can still be measured on time. Those rows go first: with thousands of coins being
 * tracked, taking them in turn reached most coins hours late and their 1h/6h results were recorded as missed.
 */
const DUE_NOW = CHECKPOINTS.map((c) => {
  const s = c.ms / 1000, grace = Math.max(s / 2, 3600);
  return `(price_${c.col} IS NULL AND recorded_at <= now() - interval '${s} seconds' AND recorded_at > now() - interval '${s + grace} seconds')`;
}).join(' OR ');

/**
 * Forward-only paper tracking (no look-ahead): prices are sampled when each checkpoint is due.
 * Tokens with no remaining pool or < $500 liquidity are recorded as dead/rugged (−100%), so failures stay in the stats.
 */
export async function updatePerformance() {
  const rows = await query<any>(`SELECT * FROM historical_performance WHERE NOT complete AND entry_price > 0 ORDER BY (${DUE_NOW}) DESC, last_checked_at ASC NULLS FIRST LIMIT 600`);
  if (!rows.length) return { updated: 0 };
  // One DexScreener lookup per chain (Solana, Base, BNB Chain). A chain whose lookup failed is skipped this round
  // rather than its coins being marked dead.
  const byChain = new Map<string, any[]>();
  for (const r of rows) byChain.set(r.chain ?? 'solana', [...(byChain.get(r.chain ?? 'solana') ?? []), r]);
  const pairsByChain = new Map<string, Awaited<ReturnType<typeof dexscreener.pairsForTokens>>>();
  for (const [chain, rs] of byChain) {
    const p = await safe(() => dexscreener.pairsForTokens(rs.map((r) => r.mint), chain), `perf pairs ${chain}`);
    if (p) pairsByChain.set(chain, p);
  }
  let updated = 0;
  await mapLimit(rows, 8, async (r) => {
    const chain = r.chain ?? 'solana';
    const pairs = pairsByChain.get(chain);
    if (!pairs) return;
    const agg = aggregatePairs(r.mint, pairs, chain);
    const price = agg?.priceUsd ?? null;
    const liq = agg?.liquidityUsd ?? null;  // null on a bonding curve: unknown here, not dead
    const dead = !agg || (liq !== null && liq < 500);
    const elapsed = Date.now() - new Date(r.recorded_at).getTime();
    const sets: string[] = ['last_checked_at=now()'];
    const vals: unknown[] = [r.mint];
    const p = (v: unknown) => { vals.push(v); return `$${vals.length}`; };
    if (dead && !r.rugged) sets.push('rugged=true', 'rugged_at=now()');
    const cur = dead ? 0 : price;
    if (cur !== null) {
      sets.push(`peak_price=GREATEST(COALESCE(peak_price,0), ${p(cur)})`);
      sets.push(`min_price=LEAST(COALESCE(min_price,${p(cur)}), ${p(cur)})`);
      sets.push(`max_drawdown_pct=GREATEST(COALESCE(max_drawdown_pct,0), CASE WHEN GREATEST(COALESCE(peak_price,0),${p(cur)})>0 THEN (1 - ${p(cur)}/GREATEST(COALESCE(peak_price,0),${p(cur)}))*100 ELSE 0 END)`);
    }
    let last = true;
    const missed: string[] = [];
    for (const cp of CHECKPOINTS) {
      if (r[`price_${cp.col}`] !== null || (r.missed_checkpoints ?? []).includes(cp.col)) continue;
      if (elapsed < cp.ms) { last = false; continue; }
      // Only an on-time measurement counts: within half the checkpoint (min 1h) after it was due.
      if (elapsed > cp.ms + Math.max(cp.ms / 2, 3_600_000)) {
        missed.push(cp.col);
        continue;
      }
      if (cur === null) { last = false; continue; }
      const ret = ((cur - r.entry_price) / r.entry_price) * 100;
      sets.push(`price_${cp.col}=${p(cur)}`, `ret_${cp.col}=${p(ret)}`);
      if (cp.col === '24h' || cp.col === '7d') sets.push(`exec_ret_${cp.col}=${p(dead ? -100 : executableReturn(r.entry_liquidity, liq, cur / r.entry_price))}`);
    }
    if (missed.length) sets.push(`missed_checkpoints=array_cat(missed_checkpoints, ${p(missed)}::text[])`);
    if (last || (dead && elapsed > 7 * 86_400_000)) sets.push('complete=true');
    await query(`UPDATE historical_performance SET ${sets.join(', ')} WHERE mint=$1`, vals);
    updated++;
  });
  logger.info({ updated }, 'performance update');
  return { updated };
}

export interface PerfStats {
  cohort: string; n: number; winRate: number | null; medianRet: number | null; avgRet: number | null;
  rugRate: number | null; medianDrawdown: number | null; medianExec: number | null;
}

export async function performanceSummary(horizon: '1h' | '6h' | '24h' | '7d' | '30d' = '24h') {
  const rows = await query<any>(`SELECT cohort, score, narrative_slug, ret_${horizon} AS ret, exec_ret_24h, max_drawdown_pct, rugged FROM historical_performance WHERE ret_${horizon} IS NOT NULL OR rugged`);
  const summarise = (label: string, rs: any[]): PerfStats => {
    const rets = rs.map((r) => (r.ret === null ? (r.rugged ? -100 : null) : Number(r.ret))).filter((x): x is number => x !== null);
    return {
      cohort: label, n: rs.length,
      winRate: rets.length ? rets.filter((x) => x > 0).length / rets.length : null,
      medianRet: median(rets), avgRet: rets.length ? rets.reduce((s, x) => s + x, 0) / rets.length : null,
      rugRate: rs.length ? rs.filter((r) => r.rugged).length / rs.length : null,
      medianDrawdown: median(rs.map((r) => r.max_drawdown_pct).filter((x) => x !== null).map(Number)),
      medianExec: median(rs.map((r) => r.exec_ret_24h).filter((x) => x !== null).map(Number)),
    };
  };
  const by = (f: (r: any) => string) => { const m = new Map<string, any[]>(); for (const r of rows) { const k = f(r); m.set(k, [...(m.get(k) ?? []), r]); } return [...m.entries()].map(([k, v]) => summarise(k, v)); };
  const alerted = rows.filter((r) => r.cohort === 'alerted');
  const falsePositiveRate = alerted.length ? alerted.filter((r) => (r.ret ?? -100) <= -50 || r.rugged).length / alerted.length : null;
  return {
    horizon,
    all: summarise('all', rows),
    byCohort: by((r) => r.cohort),
    byScore: by((r) => (r.score >= 90 ? '90+' : r.score >= 80 ? '80-89' : r.score >= 70 ? '70-79' : r.score >= 60 ? '60-69' : '<60')),
    byNarrative: by((r) => r.narrative_slug ?? 'none').sort((a, b) => b.n - a.n).slice(0, 8),
    falsePositiveRate,
  };
}
