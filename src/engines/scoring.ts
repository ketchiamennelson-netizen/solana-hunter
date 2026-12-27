import type { SecurityResult } from './security.js';
import type { UpsideResult } from './upside.js';
import { clamp } from '../lib/util.js';
import { dangerSigns, type DangerResult } from './danger.js';

export type NarrativeStage = 'BRAND_NEW' | 'EARLY_EMERGING' | 'GAINING_MOMENTUM' | 'MAINSTREAM_ATTENTION' | 'OVERCROWDED' | 'LOSING_MOMENTUM';
export type Verdict = 'HIGH-POTENTIAL WATCHLIST' | 'POSSIBLE EARLY ENTRY' | 'WAIT FOR CONFIRMATION' | 'AVOID';

export interface ScoreFeatures {
  chain?: 'solana' | 'base' | 'bsc'; // default solana
  ageHours: number | null;
  marketCap: number | null;
  liquidityUsd: number | null;
  liquidityChange1hPct: number | null;
  vol5m: number | null;
  vol1h: number | null;
  vol24h: number | null;
  buys1h: number | null;
  sells1h: number | null;
  priceChange5m: number | null;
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
export type ComponentKey = 'onChain' | 'smartMoney' | 'narrative' | 'volume' | 'liquidity' | 'holders' | 'social' | 'technical';
export interface ScoreResult {
  total: number;
  components: Record<ComponentKey, ScoreComponent>;
  classification: string;
  verdict: Verdict;
  confidence: 'LOW' | 'MEDIUM' | 'HIGH';
  confidenceReasons: string[];
  securityOverride: boolean;
  /** Spec v2 §4: security is a separate gate, not points. */
  securityGate: 'PASS' | 'WARNING' | 'REJECT';
  antiFomo: string | null;
  danger: DangerResult;
}

/** Spec v2 §5 weights. */
export const WEIGHTS: Record<ComponentKey, number> = { onChain: 20, smartMoney: 20, narrative: 15, volume: 15, liquidity: 10, holders: 10, social: 5, technical: 5 };
export const LABELS: Record<ComponentKey, string> = {
  onChain: 'On-chain buying', smartMoney: 'Smart money', narrative: 'Narrative', volume: 'Organic volume acceleration',
  liquidity: 'Liquidity', holders: 'Holder distribution', social: 'Social', technical: 'Technical / timing',
};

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
  const c = Object.fromEntries(Object.entries(WEIGHTS).map(([k, m]) => [k, comp(m)])) as Record<ComponentKey, ScoreComponent>;
  const sec = f.security;

  // ---- ON-CHAIN BUYING (20): real, distinct buyers arriving ----
  if (f.organicBuyers1h === null) c.onChain.reasons.push('0 organic-buyer data unavailable');
  else if (f.organicBuyers1h >= 50) add(c.onChain, 6, `${f.organicBuyers1h} organic buyers in 1h`);
  else if (f.organicBuyers1h >= 20) add(c.onChain, 4, `${f.organicBuyers1h} organic buyers in 1h`);
  else if (f.organicBuyers1h >= 8) add(c.onChain, 2, `${f.organicBuyers1h} organic buyers in 1h`);
  else c.onChain.reasons.push(`0 only ${f.organicBuyers1h} organic buyers in 1h`);
  if (f.netBuyers1h !== null) {
    if (f.netBuyers1h >= 30) add(c.onChain, 4, `${f.netBuyers1h} net buyers in 1h`);
    else if (f.netBuyers1h > 0) add(c.onChain, 2, `${f.netBuyers1h} net buyers in 1h`);
    else if (f.netBuyers1h < 0) add(c.onChain, -2, `more sellers than buyers in 1h (${f.netBuyers1h})`);
  }
  if (f.holderChange1hPct !== null) {
    if (f.holderChange1hPct > 10) add(c.onChain, 4, `holders +${f.holderChange1hPct.toFixed(0)}% in 1h`);
    else if (f.holderChange1hPct > 2) add(c.onChain, 2, `holders +${f.holderChange1hPct.toFixed(1)}% in 1h`);
    else if (f.holderChange1hPct < -5) add(c.onChain, -2, `holders ${f.holderChange1hPct.toFixed(0)}% in 1h`);
  }
  if (f.buys1h && f.sells1h !== null) {
    const r = f.buys1h / Math.max(1, f.sells1h);
    if (r >= 1.1 && r <= 4) add(c.onChain, 2, `buy/sell ratio ${r.toFixed(2)}`);
    else if (r > 8) c.onChain.reasons.push(`0 buy/sell ratio ${r.toFixed(1)} is abnormally one-sided`);
  }
  if (f.organicScore !== null) {
    if (f.organicScore >= 60) add(c.onChain, 4, `Jupiter organic score ${f.organicScore.toFixed(0)}`);
    else if (f.organicScore >= 40) add(c.onChain, 2, `Jupiter organic score ${f.organicScore.toFixed(0)}`);
  }

  // ---- SMART MONEY (20): only wallets proven by this system's own logged outcomes ----
  if (!f.smartMoney) c.smartMoney.reasons.push('0 smart-money data unavailable');
  else {
    const sm = f.smartMoney;
    const credible = sm.verifiedWallets + sm.earlyWallets;
    if (credible === 0) c.smartMoney.reasons.push('0 no proven wallets among top holders (wallet history still building)');
    else {
      const clusters = Math.max(1, Math.min(credible, sm.independentClusters));
      add(c.smartMoney, clamp(clusters * 5 + sm.verifiedWallets, 0, 16), `${sm.verifiedWallets} proven performers + ${sm.earlyWallets} early specialists (${clusters} independent groups)`);
      if (sm.accumulating === true) add(c.smartMoney, 4, 'proven wallets adding');
      else if (sm.accumulating === false) add(c.smartMoney, -3, 'proven wallets reducing');
    }
    if (sm.devLinkedWallets > 0) add(c.smartMoney, -4, `${sm.devLinkedWallets} developer-linked wallets among top holders`);
  }

  // ---- NARRATIVE (15): freshness, catalyst and room to grow — not hype ----
  if (!f.narrative) c.narrative.reasons.push('0 no identifiable narrative cluster (standalone token)');
  else {
    const n = f.narrative;
    const stagePts: Record<NarrativeStage, number> = { BRAND_NEW: 7, EARLY_EMERGING: 8, GAINING_MOMENTUM: 6, MAINSTREAM_ATTENTION: 3, OVERCROWDED: 1, LOSING_MOMENTUM: 0 };
    add(c.narrative, stagePts[n.stage], `narrative "${n.name}" stage ${n.stage}`);
    if (n.catalystVerified) add(c.narrative, 3, 'catalyst corroborated by independent data');
    else if (n.hasCatalyst) add(c.narrative, 1, 'catalyst hypothesised but unverified');
    if (n.tokenRank !== null && n.tokenRank <= 3 && n.tokenCount <= 10) add(c.narrative, 2, `early representative (#${n.tokenRank} of ${n.tokenCount})`);
    if (n.leaderShare !== null && n.leaderShare > 0.8 && n.tokenRank !== 1) add(c.narrative, -2, 'another token already captured most of this narrative');
    if (n.socialGrowthPct !== null && n.socialGrowthPct > 50) add(c.narrative, 2, `narrative mentions growing ${n.socialGrowthPct.toFixed(0)}%`);
  }

  // ---- ORGANIC VOLUME ACCELERATION (15) ----
  const orr = f.organicVolumeRatio1h;
  const botty = orr !== null && orr < 0.05;  // acceleration made of bot volume counts for little
  const accel = (pts: number) => (botty ? Math.floor(pts / 2) : pts);
  if (f.vol1h !== null && f.vol24h) {
    const hours = clamp(f.ageHours ?? 24, 1, 24);
    const r = f.vol1h / (f.vol24h / hours);
    if (r > 2) add(c.volume, accel(5), `1h volume ${r.toFixed(1)}x its hourly average`);
    else if (r > 1.3) add(c.volume, accel(3), `1h volume ${r.toFixed(1)}x its hourly average`);
    else c.volume.reasons.push(`0 1h volume ${r.toFixed(1)}x its hourly average (not accelerating)`);
  }
  if (f.vol5m !== null && f.vol1h) {
    const r = (f.vol5m * 12) / f.vol1h;
    if (r > 1.5) add(c.volume, accel(4), `last 5m pace ${r.toFixed(1)}x the 1h pace`);
    else if (r > 1) add(c.volume, accel(2), `last 5m pace ${r.toFixed(1)}x the 1h pace`);
  }
  if (orr === null) c.volume.reasons.push('0 organic share of volume unknown');
  else if (orr >= 0.3) add(c.volume, 4, `${(orr * 100).toFixed(0)}% of 1h volume organic`);
  else if (orr >= 0.15) add(c.volume, 2, `${(orr * 100).toFixed(0)}% of 1h volume organic`);
  else if (botty) add(c.volume, -3, `only ${(orr * 100).toFixed(1)}% of 1h volume organic (bot-driven)`);
  if (f.vol1h !== null) { if (f.vol1h >= 20_000) add(c.volume, 2, `1h volume $${Math.round(f.vol1h)}`); else if (f.vol1h >= 5_000) add(c.volume, 1, `1h volume $${Math.round(f.vol1h)}`); }

  // ---- LIQUIDITY (10) — thresholds sized for early ($5K-$150K) coins ----
  const liq = f.liquidityUsd;
  if (liq === null) c.liquidity.reasons.push('0 liquidity unknown');
  else {
    if (liq >= 40_000) add(c.liquidity, 4, `liquidity $${Math.round(liq)}`);
    else if (liq >= 15_000) add(c.liquidity, 3, `liquidity $${Math.round(liq)}`);
    else if (liq >= 5_000) add(c.liquidity, 2, `liquidity $${Math.round(liq)}`);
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
    if (slip !== undefined) { if (slip < 1) add(c.liquidity, 3, `$100 entry slippage ~${slip.toFixed(2)}%`); else if (slip < 3) add(c.liquidity, 1, `$100 entry slippage ~${slip.toFixed(2)}%`); }
  }

  // ---- HOLDER DISTRIBUTION (10) ----
  if (sec.top10Pct === null || sec.checks.holders === 'unknown') c.holders.reasons.push('0 holder distribution unknown');
  else {
    const t = sec.top10Pct;
    if (t < 15) add(c.holders, 5, `top-10 (ex-pool) ${t.toFixed(1)}%`);
    else if (t < 25) add(c.holders, 4, `top-10 (ex-pool) ${t.toFixed(1)}%`);
    else if (t < 35) add(c.holders, 2, `top-10 (ex-pool) ${t.toFixed(1)}%`);
    else c.holders.reasons.push(`0 top-10 (ex-pool) ${t.toFixed(1)}%`);
    if (sec.insiderPct !== null) {
      if (sec.insiderPct < 5) add(c.holders, 3, `insider/bundle exposure ${sec.insiderPct.toFixed(1)}%`);
      else if (sec.insiderPct < 15) add(c.holders, 1, `insider/bundle exposure ${sec.insiderPct.toFixed(1)}%`);
      else c.holders.reasons.push(`0 insider/bundle exposure ${sec.insiderPct.toFixed(1)}%`);
    }
    if (sec.devPct !== null) { if (sec.devPct < 2) add(c.holders, 2, `dev ${sec.devPct.toFixed(2)}%`); else if (sec.devPct < 5) add(c.holders, 1, `dev ${sec.devPct.toFixed(1)}%`); }
  }

  // ---- SOCIAL (5): only real, measured X data — never invented ----
  if (!f.social) c.social.reasons.push('0 no X (Twitter) data available');
  else {
    const s = f.social;
    if (s.botSuspectRatio >= 0.5) add(c.social, -2, `${(s.botSuspectRatio * 100).toFixed(0)}% of X posts look bot-driven`);
    else {
      if (s.uniqueAuthors >= 30) add(c.social, 3, `${s.uniqueAuthors} independent X accounts discussing`);
      else if (s.uniqueAuthors >= 10) add(c.social, 1, `${s.uniqueAuthors} independent X accounts discussing`);
      if (s.notableAuthors >= 2) add(c.social, 2, `${s.notableAuthors} notable accounts`);
    }
  }
  if (f.paidPromotion) add(c.social, -1, 'paid DexScreener boost active — attention partly purchased');

  // ---- TECHNICAL / TIMING (5) ----
  if (f.ageHours !== null && f.ageHours <= 24) add(c.technical, 1, `${f.ageHours.toFixed(1)}h old`);
  if (f.marketCap !== null && f.marketCap < 150_000) add(c.technical, 1, 'market cap < $150K (early)');
  if (f.priceChange1h !== null && f.priceChange1h > 0 && f.priceChange1h < 100) add(c.technical, 1, `price +${f.priceChange1h.toFixed(0)}% 1h (rising, not vertical)`);
  if (f.priceChange24h !== null) { if (f.priceChange24h < 500) add(c.technical, 1, 'not over-extended (24h < +500%)'); else c.technical.reasons.push(`0 already +${f.priceChange24h.toFixed(0)}% in 24h`); }
  if (f.priceChange5m !== null && f.priceChange5m > -10) add(c.technical, 1, 'not dumping in the last 5m');

  for (const k of Object.keys(c) as ComponentKey[]) c[k].score = clamp(Math.round(c[k].score * 10) / 10, 0, c[k].max);
  const total = Math.round(Object.values(c).reduce((s, x) => s + x.score, 0) * 10) / 10;

  // ---- Confidence: how much of the evidence is actually available ----
  const confidenceReasons: string[] = [];
  let gaps = 0;
  if (sec.unknowns.length) { gaps += sec.unknowns.length; confidenceReasons.push(`${sec.unknowns.length} security checks unverifiable`); }
  if (!f.social) { gaps++; confidenceReasons.push('no social (X) data'); }
  if (!f.smartMoney || (f.smartMoney.verifiedWallets + f.smartMoney.earlyWallets === 0)) { gaps++; confidenceReasons.push('no proven smart-money evidence'); }
  if (!f.narrative) { gaps++; confidenceReasons.push('no narrative identified'); }
  if (f.organicBuyers1h === null) { gaps++; confidenceReasons.push('no organic-flow data'); }
  const confidence = gaps <= 1 ? 'HIGH' : gaps <= 3 ? 'MEDIUM' : 'LOW';

  // ---- Anti-FOMO (spec v2): a coin that already ran is never an "early entry" ----
  let antiFomo: string | null = null;
  if (f.priceChange1h !== null && f.priceChange1h >= 100) antiFomo = `already +${f.priceChange1h.toFixed(0)}% in 1h — chasing a vertical move`;
  else if (f.priceChange24h !== null && f.priceChange24h >= 500) antiFomo = `already +${f.priceChange24h.toFixed(0)}% in 24h`;
  else if (f.priceChange5m !== null && f.priceChange5m >= 40) antiFomo = `+${f.priceChange5m.toFixed(0)}% in 5 minutes — wait for it to settle`;

  // ---- Security gate ----
  const securityGate = sec.classification;
  const securityOverride = securityGate === 'REJECT';
  const classification = securityOverride ? 'REJECT (SECURITY GATE)' : classify(total);
  let verdict: Verdict;
  // Learned from logged results: holds coins back, never adds points.
  const danger = dangerSigns({ ...f, top10Pct: sec.checks.holders === 'unknown' ? null : sec.top10Pct });
  if (securityOverride || danger.high || total < 70) verdict = 'AVOID';
  else if (antiFomo) verdict = 'WAIT FOR CONFIRMATION';
  else if (total >= 80 && securityGate === 'PASS' && confidence !== 'LOW') verdict = 'POSSIBLE EARLY ENTRY';
  else if (total >= 80) verdict = 'HIGH-POTENTIAL WATCHLIST';
  else verdict = 'WAIT FOR CONFIRMATION';

  return { total, components: c, classification, verdict, confidence, confidenceReasons, securityOverride, securityGate, antiFomo, danger };
}
