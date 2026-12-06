import type { SecurityResult } from './security.js';
import type { UpsideResult } from './upside.js';
import { clamp } from '../lib/util.js';

export type NarrativeStage = 'BRAND_NEW' | 'EARLY_EMERGING' | 'GAINING_MOMENTUM' | 'MAINSTREAM_ATTENTION' | 'OVERCROWDED' | 'LOSING_MOMENTUM';
export type Verdict = 'HIGH-POTENTIAL WATCHLIST' | 'POSSIBLE EARLY ENTRY' | 'WAIT FOR CONFIRMATION' | 'AVOID';

export interface ScoreFeatures {
  ageHours: number | null;
  marketCap: number | null;
  liquidityUsd: number | null;
  liquidityChange1hPct: number | null;
  vol1h: number | null;
  vol24h: number | null;
  buys1h: number | null;
  sells1h: number | null;
  priceChange1h: number | null;
  priceChange24h: number | null;
  holderCount: number | null;
  holderChange1hPct: number | null;
  organicBuyers1h: number | null;
  netBuyers1h: number | null;
  organicVolumeRatio1h: number | null;
  organicScore: number | null;     // Jupiter organic score 0-100
  paidPromotion: boolean;          // DexScreener boosts active
  security: SecurityResult;
  narrative: {
    name: string; stage: NarrativeStage; catalystVerified: boolean; hasCatalyst: boolean;
    tokenRank: number | null; tokenCount: number; socialGrowthPct: number | null; leaderShare: number | null;
  } | null;
  social: { mentions: number; uniqueAuthors: number; notableAuthors: number; botSuspectRatio: number } | null;
  smartMoney: { verifiedWallets: number; earlyWallets: number; independentClusters: number; accumulating: boolean | null; devLinkedWallets: number } | null;
  developer: { riskLevel: string; tokensLaunched: number | null } | null;
  upside: UpsideResult | null;
}

export interface ScoreComponent { score: number; max: number; reasons: string[] }
export interface ScoreResult {
  total: number;
  components: Record<'narrative' | 'community' | 'smartMoney' | 'security' | 'liquidity' | 'distribution' | 'momentum' | 'timing', ScoreComponent>;
  classification: string;
  verdict: Verdict;
  confidence: 'LOW' | 'MEDIUM' | 'HIGH';
  confidenceReasons: string[];
  securityOverride: boolean;
}

const comp = (max: number): ScoreComponent => ({ score: 0, max, reasons: [] });
const add = (c: ScoreComponent, pts: number, reason: string) => { c.score += pts; c.reasons.push(`${pts >= 0 ? '+' : ''}${pts} ${reason}`); };

export function classify(total: number): string {
  if (total >= 90) return 'EXCEPTIONAL RESEARCH CANDIDATE';
  if (total >= 80) return 'HIGH-POTENTIAL WATCHLIST';
  if (total >= 70) return 'MONITOR FOR CONFIRMATION';
  if (total >= 60) return 'WEAK OPPORTUNITY';
  return 'REJECT';
}

export function scoreToken(f: ScoreFeatures): ScoreResult {
  const c = {
    narrative: comp(20), community: comp(15), smartMoney: comp(15), security: comp(20),
    liquidity: comp(10), distribution: comp(10), momentum: comp(5), timing: comp(5),
  };

  // ---- NARRATIVE (20) — hype alone does not score; freshness, catalyst & room to grow do ----
  if (!f.narrative) {
    c.narrative.reasons.push('0 no identifiable narrative cluster (standalone token)');
  } else {
    const n = f.narrative;
    const stagePts: Record<NarrativeStage, number> = { BRAND_NEW: 9, EARLY_EMERGING: 11, GAINING_MOMENTUM: 8, MAINSTREAM_ATTENTION: 4, OVERCROWDED: 1, LOSING_MOMENTUM: 0 };
    add(c.narrative, stagePts[n.stage], `narrative "${n.name}" stage ${n.stage}`);
    if (n.catalystVerified) add(c.narrative, 4, 'catalyst corroborated by independent social data');
    else if (n.hasCatalyst) add(c.narrative, 1, 'catalyst hypothesised but unverified');
    if (n.tokenRank !== null && n.tokenRank <= 3 && n.tokenCount <= 10) add(c.narrative, 3, `early representative (#${n.tokenRank} of ${n.tokenCount} tokens)`);
    if (n.leaderShare !== null && n.leaderShare > 0.8 && n.tokenRank !== 1) add(c.narrative, -2, 'another token already captured most of this narrative');
    if (n.socialGrowthPct !== null && n.socialGrowthPct > 50) add(c.narrative, 2, `social mentions growing ${n.socialGrowthPct.toFixed(0)}%`);
  }

  // ---- ORGANIC COMMUNITY (15) ----
  if (f.holderCount === null) c.community.reasons.push('0 holder count unknown');
  else if (f.holderCount >= 2000) add(c.community, 4, `${f.holderCount} holders`);
  else if (f.holderCount >= 800) add(c.community, 3, `${f.holderCount} holders`);
  else if (f.holderCount >= 300) add(c.community, 2, `${f.holderCount} holders`);
  else add(c.community, 1, `only ${f.holderCount} holders`);
  if (f.holderChange1hPct !== null) {
    if (f.holderChange1hPct > 10) add(c.community, 3, `holders +${f.holderChange1hPct.toFixed(0)}% in 1h`);
    else if (f.holderChange1hPct > 2) add(c.community, 2, `holders +${f.holderChange1hPct.toFixed(1)}% in 1h`);
    else if (f.holderChange1hPct < -5) add(c.community, -1, `holders ${f.holderChange1hPct.toFixed(0)}% in 1h`);
  }
  if (f.organicBuyers1h !== null) {
    if (f.organicBuyers1h >= 50) add(c.community, 4, `${f.organicBuyers1h} organic buyers in 1h`);
    else if (f.organicBuyers1h >= 20) add(c.community, 3, `${f.organicBuyers1h} organic buyers in 1h`);
    else if (f.organicBuyers1h >= 8) add(c.community, 1, `${f.organicBuyers1h} organic buyers in 1h`);
    else c.community.reasons.push(`0 only ${f.organicBuyers1h} organic buyers in 1h`);
  }
  if (f.netBuyers1h !== null && f.netBuyers1h > 0) add(c.community, 2, `${f.netBuyers1h} net buyers in 1h`);
  if (f.social) {
    const s = f.social;
    if (s.uniqueAuthors >= 30 && s.botSuspectRatio < 0.3) add(c.community, 2, `${s.uniqueAuthors} independent X accounts discussing`);
    else if (s.botSuspectRatio >= 0.5) add(c.community, -2, `${(s.botSuspectRatio * 100).toFixed(0)}% of X posts look bot-driven`);
  } else c.community.reasons.push('0 social data unavailable');
  if (f.paidPromotion) c.community.reasons.push('note: paid DexScreener boost active — attention partly purchased');

  // ---- SMART MONEY (15) ----
  if (!f.smartMoney) c.smartMoney.reasons.push('0 smart-money data unavailable');
  else {
    const sm = f.smartMoney;
    const credible = sm.verifiedWallets + sm.earlyWallets;
    if (credible === 0) c.smartMoney.reasons.push('0 no historically-verified wallets observed in top holders');
    else {
      const clusters = Math.max(1, Math.min(credible, sm.independentClusters));
      add(c.smartMoney, clamp(clusters * 4 + sm.verifiedWallets * 1, 0, 12), `${sm.verifiedWallets} verified performers + ${sm.earlyWallets} early specialists (${clusters} independent clusters)`);
      if (sm.accumulating === true) add(c.smartMoney, 3, 'tracked wallets increasing positions');
      else if (sm.accumulating === false) add(c.smartMoney, -2, 'tracked wallets reducing positions');
    }
    if (sm.devLinkedWallets > 0) add(c.smartMoney, -3, `${sm.devLinkedWallets} developer-linked wallets among top holders`);
  }

  // ---- SECURITY (20) ----
  const sec = f.security;
  if (sec.classification === 'PASS') add(c.security, 16, 'all required security checks passed');
  else if (sec.classification === 'WARNING') add(c.security, 9, `WARNING: ${sec.warnings.length} warnings, ${sec.unknowns.length} unknowns`);
  else c.security.reasons.push(`0 REJECT: ${sec.critical.join('; ')}`);
  if (sec.classification !== 'REJECT') {
    if (sec.lpLockedPct !== null && sec.lpLockedPct >= 99) add(c.security, 2, 'LP fully locked/burned');
    if (sec.devPct !== null && sec.devPct < 1) add(c.security, 2, 'developer holds <1%');
    const penalty = Math.min(6, sec.warnings.length);
    if (penalty && sec.classification === 'WARNING') add(c.security, -penalty, 'warnings penalty');
    if (f.developer?.riskLevel === 'high') add(c.security, -4, 'developer wallet high risk');
  }

  // ---- LIQUIDITY (10) ----
  const liq = f.liquidityUsd;
  if (liq === null) c.liquidity.reasons.push('0 liquidity unknown');
  else {
    if (liq >= 80_000) add(c.liquidity, 5, `liquidity $${Math.round(liq)}`);
    else if (liq >= 40_000) add(c.liquidity, 4, `liquidity $${Math.round(liq)}`);
    else if (liq >= 15_000) add(c.liquidity, 3, `liquidity $${Math.round(liq)}`);
    else add(c.liquidity, 1, `thin liquidity $${Math.round(liq)}`);
    if (f.marketCap) {
      const r = liq / f.marketCap;
      if (r >= 0.1 && r <= 0.6) add(c.liquidity, 2, `healthy liquidity/mcap ${(r * 100).toFixed(0)}%`);
      else if (r < 0.05) add(c.liquidity, -1, `low liquidity/mcap ${(r * 100).toFixed(1)}%`);
    }
    if (f.liquidityChange1hPct !== null) {
      if (f.liquidityChange1hPct >= 0) add(c.liquidity, 1, 'liquidity stable/growing (1h)');
      else if (f.liquidityChange1hPct < -15) add(c.liquidity, -2, `liquidity ${f.liquidityChange1hPct.toFixed(0)}% (1h)`);
    }
    const slip = f.upside?.entrySlippagePct?.[100];
    if (slip !== undefined) { if (slip < 0.5) add(c.liquidity, 2, `$100 entry slippage ~${slip.toFixed(2)}%`); else if (slip < 1.5) add(c.liquidity, 1, `$100 entry slippage ~${slip.toFixed(2)}%`); }
  }

  // ---- HOLDER DISTRIBUTION (10) ----
  if (sec.top10Pct === null || sec.checks.holders === 'unknown') c.distribution.reasons.push('0 holder distribution unknown');
  else {
    const t = sec.top10Pct;
    if (t < 15) add(c.distribution, 5, `top-10 (ex-pool) ${t.toFixed(1)}%`);
    else if (t < 25) add(c.distribution, 4, `top-10 (ex-pool) ${t.toFixed(1)}%`);
    else if (t < 35) add(c.distribution, 2, `top-10 (ex-pool) ${t.toFixed(1)}%`);
    else c.distribution.reasons.push(`0 top-10 (ex-pool) ${t.toFixed(1)}%`);
    if (sec.insiderPct !== null) {
      if (sec.insiderPct < 5) add(c.distribution, 3, `insider/cluster exposure ${sec.insiderPct.toFixed(1)}%`);
      else if (sec.insiderPct < 15) add(c.distribution, 1, `insider/cluster exposure ${sec.insiderPct.toFixed(1)}%`);
      else c.distribution.reasons.push(`0 insider/cluster exposure ${sec.insiderPct.toFixed(1)}%`);
    }
    if (sec.devPct !== null) { if (sec.devPct < 2) add(c.distribution, 2, `dev ${sec.devPct.toFixed(2)}%`); else if (sec.devPct < 5) add(c.distribution, 1, `dev ${sec.devPct.toFixed(1)}%`); }
  }

  // ---- MOMENTUM (5) ----
  if (f.vol1h !== null && f.vol24h) {
    const ratio = f.vol1h / (f.vol24h / 24);
    if (ratio > 1.5) add(c.momentum, 2, `1h volume ${ratio.toFixed(1)}x hourly average`);
  }
  if (f.buys1h && f.sells1h !== null) {
    const r = f.buys1h / Math.max(1, f.sells1h);
    if (r >= 1.1 && r <= 4) add(c.momentum, 1, `buy/sell ratio ${r.toFixed(2)}`);
  }
  if (f.priceChange1h !== null && f.priceChange1h > 0 && f.priceChange1h < 300) add(c.momentum, 1, `price +${f.priceChange1h.toFixed(0)}% 1h`);
  if (f.holderChange1hPct !== null && f.holderChange1hPct > 0) add(c.momentum, 1, 'holder count rising');

  // ---- ENTRY TIMING (5) ----
  if (f.ageHours !== null) { if (f.ageHours <= 24) add(c.timing, 2, `${f.ageHours.toFixed(1)}h old`); else if (f.ageHours <= 72) add(c.timing, 1, `${f.ageHours.toFixed(0)}h old`); }
  if (f.marketCap !== null) { if (f.marketCap < 150_000) add(c.timing, 2, 'market cap < $150K'); else if (f.marketCap < 400_000) add(c.timing, 1, 'market cap < $400K'); }
  if (f.priceChange24h !== null) { if (f.priceChange24h < 500) add(c.timing, 1, 'not yet over-extended (24h < +500%)'); else c.timing.reasons.push(`0 already +${f.priceChange24h.toFixed(0)}% in 24h`); }

  for (const k of Object.keys(c) as (keyof typeof c)[]) c[k].score = clamp(Math.round(c[k].score * 10) / 10, 0, c[k].max);
  let total = Object.values(c).reduce((s, x) => s + x.score, 0);
  total = Math.round(total * 10) / 10;

  // ---- Confidence: how much of the evidence is actually available ----
  const confidenceReasons: string[] = [];
  let gaps = 0;
  if (sec.unknowns.length) { gaps += sec.unknowns.length; confidenceReasons.push(`${sec.unknowns.length} security checks unverifiable`); }
  if (!f.social) { gaps++; confidenceReasons.push('no social (X) data'); }
  if (!f.smartMoney || (f.smartMoney.verifiedWallets + f.smartMoney.earlyWallets === 0)) { gaps++; confidenceReasons.push('no verified smart-money evidence'); }
  if (!f.narrative) { gaps++; confidenceReasons.push('no narrative identified'); }
  if (f.organicBuyers1h === null) { gaps++; confidenceReasons.push('no organic-flow data'); }
  const confidence = gaps <= 1 ? 'HIGH' : gaps <= 3 ? 'MEDIUM' : 'LOW';

  const securityOverride = sec.classification === 'REJECT';
  const classification = securityOverride ? 'REJECT (SECURITY OVERRIDE)' : classify(total);
  let verdict: Verdict;
  if (securityOverride || total < 70) verdict = 'AVOID';
  else if (total >= 80 && sec.classification === 'PASS' && c.timing.score >= 3 && confidence !== 'LOW') verdict = 'POSSIBLE EARLY ENTRY';
  else if (total >= 80) verdict = 'HIGH-POTENTIAL WATCHLIST';
  else verdict = 'WAIT FOR CONFIRMATION';

  return { total, components: c, classification, verdict, confidence, confidenceReasons, securityOverride };
}
