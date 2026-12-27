import { query } from '../db/pool.js';
import { redis } from '../queue/connection.js';
import { collectMarket } from './market.js';
import { rugcheck, type RcReport } from '../providers/rugcheck.js';
import { runSellTest, type SellTest } from './sellTest.js';
import { safe } from '../lib/http.js';
import { evaluateSecurity, type SecurityResult } from './security.js';
import { investigateDeveloper, type DeveloperReport } from './developer.js';
import { recordHolders, smartMoneyForToken } from './smartMoney.js';
import { narrativeForToken } from './narrative.js';
import { tokenSocial } from './social.js';
import { computeUpside, type UpsideResult, type TargetOdds } from './upside.js';
import { scoreToken, type ScoreResult } from './scoring.js';
import { getSettings } from '../config/settings.js';
import { applyFilters } from './discovery.js';
import type { AggregatedMarket } from '../providers/dexscreener.js';
import type { JupToken } from '../providers/jupiter.js';

/** Pipeline context handed between workers via Redis (1h TTL). */
export interface Ctx {
  mint: string;
  monitor?: boolean;
  market?: AggregatedMarket | null;
  jup?: JupToken | null;
  rug?: RcReport | null;
  rugAvailable?: boolean;
  security?: SecurityResult;
  developer?: DeveloperReport;
  sellTest?: SellTest | null;
}

const key = (mint: string) => `ctx:${mint}`;
export async function loadCtx(mint: string): Promise<Ctx> {
  const raw = await redis.get(key(mint));
  return raw ? (JSON.parse(raw) as Ctx) : { mint };
}
export async function saveCtx(ctx: Ctx) { await redis.set(key(ctx.mint), JSON.stringify(ctx), 'EX', 3600); }

export async function stepMarket(ctx: Ctx) {
  const { market, jup } = await collectMarket(ctx.mint);
  ctx.market = market; ctx.jup = jup;
  if (!market && !jup) await query(`UPDATE tokens SET status='dead', status_reason='no market data from any provider' WHERE mint=$1 AND status<>'qualified'`, [ctx.mint]);
  return ctx;
}

async function previousSecurity(mint: string) {
  const r = (await query<any>('SELECT dev_pct, top10_pct FROM security_reports WHERE mint=$1 ORDER BY created_at DESC LIMIT 1', [mint]))[0];
  const s = (await query<any>('SELECT liquidity_usd FROM token_snapshots WHERE mint=$1 ORDER BY taken_at DESC OFFSET 1 LIMIT 1', [mint]))[0];
  if (!r && !s) return null;
  return { devPct: r?.dev_pct ?? null, top10Pct: r?.top10_pct ?? null, liquidityUsd: s?.liquidity_usd ?? null };
}

export async function stepSecurity(ctx: Ctx) {
  const rug = await safe(() => rugcheck.report(ctx.mint), 'rugcheck');
  ctx.rug = rug; ctx.rugAvailable = !!rug;
  ctx.security = evaluateSecurity({ mint: ctx.mint, rug, jup: ctx.jup ?? null, market: ctx.market ?? null, prev: await previousSecurity(ctx.mint) });
  return ctx;
}

export async function stepDeveloper(ctx: Ctx) {
  // Honeypot test: quotes only. Skipped when security already rejected the token (saves the rate-limited quote API).
  ctx.sellTest = ctx.security?.classification === 'REJECT' ? undefined : await runSellTest(ctx.mint);
  ctx.developer = await investigateDeveloper(ctx.mint, ctx.rug ?? null, ctx.jup ?? null);
  // Our own evidence of a serial rugger is a critical finding even if RugCheck missed it.
  ctx.security = evaluateSecurity({
    mint: ctx.mint, rug: ctx.rug ?? null, jup: ctx.jup ?? null, market: ctx.market ?? null, prev: await previousSecurity(ctx.mint),
    devRugHistory: ctx.developer.riskLevel === 'critical' ? true : ctx.developer.rugHistory,
    devRisk: { level: ctx.developer.riskLevel, notes: ctx.developer.notes },
    sellTest: ctx.security?.classification === 'REJECT' && ctx.sellTest === undefined ? undefined : ctx.sellTest ?? null,
  });
  return ctx;
}

function ageHours(ctx: Ctx): number | null {
  const c = ctx.jup?.firstPool?.createdAt ?? ctx.jup?.createdAt ?? (ctx.market?.pairCreatedAt ? new Date(ctx.market.pairCreatedAt).toISOString() : null);
  return c ? (Date.now() - Date.parse(c)) / 3_600_000 : null;
}

export async function stepSmartMoney(ctx: Ctx) {
  if (ctx.security?.holders.length) {
    await recordHolders(ctx.mint, ctx.security.holders, ctx.market?.marketCap ?? ctx.jup?.mcap ?? null, ageHours(ctx), ctx.developer?.address ?? null);
  }
  return ctx;
}

/**
 * Spec v2 §8: price-target odds come only from this system's own logged outcomes (score-v2 tokens with a similar score,
 * at least 7 days old so the window is complete; rugged/dead tokens count as misses). Otherwise INSUFFICIENT DATA.
 * Peaks are only known at measured checkpoints, so hit rates are a floor, not an exact figure.
 */
export const MIN_BASE_RATE_SAMPLE = 30;
export async function targetOdds(score: number, chain = 'solana'): Promise<TargetOdds> {
  const r = (await query<any>(`SELECT count(*)::int n,
      count(*) FILTER (WHERE peak_price >= entry_price*2)::int x2,
      count(*) FILTER (WHERE peak_price >= entry_price*5)::int x5,
      count(*) FILTER (WHERE peak_price >= entry_price*10)::int x10,
      count(*) FILTER (WHERE rugged)::int rugged
    FROM historical_performance WHERE score_version=2 AND entry_price > 0 AND recorded_at < now() - interval '7 days'
      AND score BETWEEN $1 AND $2 AND chain=$3`, [score - 10, score + 10, chain]))[0];
  const n = r?.n ?? 0;
  if (n < MIN_BASE_RATE_SAMPLE) return { sufficient: false, n, needed: MIN_BASE_RATE_SAMPLE, rows: [], ruggedPct: null };
  const pct = (k: number) => Math.round((k / n) * 1000) / 10;
  return { sufficient: true, n, needed: MIN_BASE_RATE_SAMPLE, ruggedPct: pct(r.rugged),
    rows: [{ multiple: 2, hitPct: pct(r.x2) }, { multiple: 5, hitPct: pct(r.x5) }, { multiple: 10, hitPct: pct(r.x10) }] };
}

export interface ScoredResult {
  mint: string; ctx: Ctx; score: ScoreResult; upside: UpsideResult; security: SecurityResult;
  narrative: Awaited<ReturnType<typeof narrativeForToken>>; smartMoney: Awaited<ReturnType<typeof smartMoneyForToken>>;
  social: Awaited<ReturnType<typeof tokenSocial>>; snapshot: any; token: any; filterMisses: string[]; passedFilters: boolean;
  paidPromotion: boolean; ageHours: number | null; scoreId: number;
}

export async function stepScore(ctx: Ctx): Promise<ScoredResult> {
  const settings = await getSettings();
  const security = ctx.security ?? evaluateSecurity({ mint: ctx.mint, rug: null, jup: ctx.jup ?? null, market: ctx.market ?? null });
  const [snapshot, prevSnap] = await query<any>('SELECT * FROM token_snapshots WHERE mint=$1 ORDER BY taken_at DESC LIMIT 2', [ctx.mint]);
  const token = (await query<any>('SELECT * FROM tokens WHERE mint=$1', [ctx.mint]))[0];
  const narrative = await narrativeForToken(ctx.mint);
  const smartMoney = await smartMoneyForToken(ctx.mint);
  const paidPromotion = (ctx.market?.activeBoosts ?? 0) > 0;
  const age = ageHours(ctx);
  const mcap = ctx.market?.marketCap ?? ctx.jup?.mcap ?? null;
  const liq = ctx.market?.liquidityUsd ?? ctx.jup?.liquidity ?? null;
  const s1 = ctx.jup?.stats1h;
  const upside = computeUpside({ marketCap: mcap, fdv: ctx.market?.fdv ?? ctx.jup?.fdv ?? null, priceUsd: ctx.market?.priceUsd ?? ctx.jup?.usdPrice ?? null,
    liquidityUsd: liq, feePct: settings.feePct });

  const base = {
    ageHours: age, marketCap: mcap, liquidityUsd: liq,
    liquidityChange1hPct: s1?.liquidityChange ?? (prevSnap?.liquidity_usd && liq ? ((liq - prevSnap.liquidity_usd) / prevSnap.liquidity_usd) * 100 : null),
    vol5m: ctx.market?.volume.m5 ?? null, vol1h: ctx.market?.volume.h1 ?? null, vol24h: ctx.market?.volume.h24 ?? null,
    buys1h: ctx.market?.buys1h ?? s1?.numBuys ?? null, sells1h: ctx.market?.sells1h ?? s1?.numSells ?? null,
    priceChange5m: ctx.market?.priceChange5m ?? ctx.jup?.stats5m?.priceChange ?? null,
    priceChange1h: ctx.market?.priceChange1h ?? s1?.priceChange ?? null, priceChange24h: ctx.market?.priceChange24h ?? null,
    holderCount: ctx.jup?.holderCount ?? ctx.rug?.totalHolders ?? null, holderChange1hPct: s1?.holderChange ?? null,
    organicBuyers1h: s1?.numOrganicBuyers ?? null, netBuyers1h: s1?.numNetBuyers ?? null,
    organicVolumeRatio1h: snapshot?.organic_volume_ratio_1h ?? null, organicScore: ctx.jup?.organicScore ?? null,
    paidPromotion, security,
    narrative: narrative ? { name: narrative.name, stage: narrative.stage, catalystVerified: narrative.catalystVerified, hasCatalyst: narrative.hasCatalyst,
      tokenRank: narrative.tokenRank, tokenCount: narrative.tokenCount, socialGrowthPct: narrative.socialGrowthPct, leaderShare: narrative.leaderShare } : null,
    smartMoney, developer: ctx.developer ? { riskLevel: ctx.developer.riskLevel, tokensLaunched: ctx.developer.tokensLaunched } : null,
    upside, social: null as Awaited<ReturnType<typeof tokenSocial>>,
  };
  let score = scoreToken(base);
  // Spend social-API quota only on tokens that are already plausible and not rejected.
  let social: Awaited<ReturnType<typeof tokenSocial>> = null;
  if (!score.securityOverride && score.total >= 55) {
    social = await tokenSocial(ctx.mint, token?.symbol ?? null);
    if (social) score = scoreToken({ ...base, social });
  }
  upside.targetOdds = score.securityOverride ? null : await targetOdds(score.total);

  const filter = applyFilters({
    ageMin: age !== null ? age * 60 : null, mcap, liquidity: liq, vol1h: base.vol1h, vol24h: base.vol24h,
    holderChange1h: base.holderChange1hPct, netBuyers1h: base.netBuyers1h, liquidityChange1h: base.liquidityChange1hPct,
  }, settings);

  await query(`INSERT INTO security_reports (mint, classification, mint_authority, freeze_authority, token_program, extensions, transfer_fee_pct,
      lp_locked_pct, top10_pct, top20_pct, top_holder_pct, dev_pct, insider_pct, insider_networks, rugcheck_score, critical_issues, warnings, unknowns, checks_completed, raw)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)`,
    [ctx.mint, security.classification, security.mintAuthority, security.freezeAuthority, security.tokenProgram, JSON.stringify(security.extensions),
      security.transferFeePct, security.lpLockedPct, security.top10Pct, security.top20Pct, security.topHolderPct, security.devPct, security.insiderPct,
      security.insiderNetworks, security.rugcheckScore, JSON.stringify(security.critical), JSON.stringify(security.warnings), JSON.stringify(security.unknowns),
      JSON.stringify(security.checks), JSON.stringify({ rugcheck_risks: ctx.rug?.risks ?? null, holders: security.holders.slice(0, 20) })]);

  const c = score.components;
  const scoreRow = (await query<{ id: number }>(`INSERT INTO opportunity_scores (mint, total, narrative, smart_money, liquidity, on_chain, volume_accel, holders, social, technical,
      score_version, classification, verdict, security_classification, confidence, explanation, upside, passed_filters, filter_misses)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,2,$11,$12,$13,$14,$15,$16,$17,$18) RETURNING id`,
    [ctx.mint, score.total, c.narrative.score, c.smartMoney.score, c.liquidity.score, c.onChain.score, c.volume.score, c.holders.score, c.social.score,
      c.technical.score, score.classification, score.verdict, security.classification, score.confidence,
      JSON.stringify({ components: c, confidenceReasons: score.confidenceReasons, antiFomo: score.antiFomo, danger: score.danger }), JSON.stringify(upside), filter.pass, JSON.stringify(filter.misses)]))[0];

  const status = security.classification === 'REJECT' ? 'rejected' : score.total >= 70 ? 'qualified' : 'analysed';
  await query(`UPDATE tokens SET status=$2, status_reason=$3, latest_score=$4, latest_security=$5, last_analysed_at=now(), updated_at=now() WHERE mint=$1`,
    [ctx.mint, status, security.classification === 'REJECT' ? security.critical[0] : score.classification, score.total, security.classification]);

  // Paper-tracking cohort: every scored token, qualified or rejected, measured forward from first scoring.
  const cohort = security.classification === 'REJECT' ? 'rejected_security' : score.total >= settings.alertMinScore ? 'qualified_no_alert' : 'rejected_score';
  await query(`INSERT INTO historical_performance (mint, cohort, score, security_classification, verdict, narrative_slug, entry_price, entry_mcap, entry_liquidity, peak_price, min_price, score_version)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$7,$7,2) ON CONFLICT (mint) DO NOTHING`,
    [ctx.mint, cohort, score.total, security.classification, score.verdict, narrative?.slug ?? null, ctx.market?.priceUsd ?? ctx.jup?.usdPrice ?? null, mcap, liq]);

  return { mint: ctx.mint, ctx, score, upside, security, narrative, smartMoney, social, snapshot, token, filterMisses: filter.misses, passedFilters: filter.pass, paidPromotion, ageHours: age, scoreId: scoreRow.id };
}

/** Run the whole pipeline inline (used by /details and the integration test). */
export async function analyzeNow(mint: string): Promise<ScoredResult> {
  const ctx: Ctx = { mint };
  await stepMarket(ctx);
  await stepSecurity(ctx);
  await stepDeveloper(ctx);
  await stepSmartMoney(ctx);
  return stepScore(ctx);
}
