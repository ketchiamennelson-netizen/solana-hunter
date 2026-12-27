import { query } from '../db/pool.js';
import { safe } from '../lib/http.js';
import { logger } from '../lib/logger.js';
import { dangerLine } from './danger.js';
import { fmtUsd, fmtPct, mapLimit } from '../lib/util.js';
import { dexscreener, aggregatePairs, type AggregatedMarket } from '../providers/dexscreener.js';
import { EVM_CHAINS, geckoterminal, goplus, honeypotIs, gtTokenAddress, type EvmChain, type GtPool } from '../providers/evm.js';
import { applyFilters } from './discovery.js';
import { evaluateEvmSecurity, type EvmSecurityExtra } from './evmSecurity.js';
import { scoreToken, LABELS, type ComponentKey, type ScoreResult } from './scoring.js';
import { computeUpside, type UpsideResult } from './upside.js';
import { targetOdds } from './pipeline.js';
import type { SecurityResult } from './security.js';
import type { Settings } from '../config/settings.js';

/**
 * Base and BNB Chain scanning (user choice, 21 Dec: "Solana + Base + BNB").
 * Discovery: GeckoTerminal newest + trending pools, DexScreener profiles/boosts on that chain, and re-checks.
 * Security: GoPlus + honeypot.is (see evmSecurity.ts). Scoring: the same spec-v2 scorer as Solana; data that does not
 * exist for these chains (Jupiter organic flow, proven smart-money wallets, narratives, X data) scores 0, never invented.
 */

// Quote/base assets that show up as the "base token" of some pools: never memecoin candidates.
const NOT_CANDIDATES = new Set([
  '0x4200000000000000000000000000000000000006', // WETH (Base)
  '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', // USDC (Base)
  '0xfde4c96c8593536e31f229ea8f37b2ada2699bb2', // USDT (Base)
  '0x50c5725949a6f0c72e6c4a641f24049a917db0cb', // DAI (Base)
  '0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c', // WBNB
  '0x55d398326f99059ff775485246999027b3197955', // USDT (BSC)
  '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d', // USDC (BSC)
  '0xe9e7cea3dedca5984780bafc599bd69add087d56', // BUSD
  '0x2170ed0880ac9a755fd29b2688956bd959f933f8', // ETH (BSC)
]);
const RECHECK_MIN_SCORE = 15;
/**
 * Highest score the spec-v2 scorer can give with the data that exists on Base/BNB Chain (no Jupiter organic flow,
 * holder growth, proven wallets, narratives or X data): on-chain 6 + volume 11 + liquidity 9 + holders 7 + technical 5.
 * 80+ alerts are therefore not reachable on these chains; WATCH messages use a lower, chain-specific bar.
 */
export const EVM_MAX_SCORE = 38;
const isAddr = (a: string) => /^0x[0-9a-f]{40}$/.test(a);

export interface EvmScored {
  chain: EvmChain; address: string; name: string | null; symbol: string | null;
  market: AggregatedMarket; gecko: GtPool | null; security: SecurityResult; extra: EvmSecurityExtra;
  score: ScoreResult; upside: UpsideResult; ageHours: number | null; filterMisses: string[]; netBuyers1h: number | null;
}

const num = (v: string | null | undefined) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

export async function evmScan(chain: EvmChain, s: Settings, limit: number) {
  const sources: Record<string, string[]> = {};
  const note = (src: string, addrs: string[]) => { for (const a of addrs.map((x) => x.toLowerCase())) if (isAddr(a) && !NOT_CANDIDATES.has(a)) (sources[a] ??= []).push(src); };
  const gecko = new Map<string, GtPool>();  // token → its deepest GeckoTerminal pool seen this run

  const [fresh, trending, profiles, boosts] = await Promise.all([
    safe(() => geckoterminal.newPools(chain, 3), `gt new ${chain}`),
    safe(() => geckoterminal.trendingPools(chain), `gt trending ${chain}`),
    safe(() => dexscreener.latestProfiles(), 'ds profiles'),
    safe(() => dexscreener.latestBoosts(), 'ds boosts'),
  ]);
  for (const [src, list] of [['gecko_new', fresh], ['gecko_trending', trending]] as const) {
    for (const p of list ?? []) {
      const a = gtTokenAddress(p.relationships.base_token.data.id);
      note(src, [a]);
      const prev = gecko.get(a);
      if (!prev || (num(p.attributes.reserve_in_usd) ?? 0) > (num(prev.attributes.reserve_in_usd) ?? 0)) gecko.set(a, p);
    }
  }
  const onChain = (x: typeof profiles) => (x ?? []).filter((p) => p.chainId === chain).map((p) => p.tokenAddress);
  note('dexscreener_profile', onChain(profiles));
  note('dexscreener_boost', onChain(boosts));

  // Re-checks: coins first seen too young/small (GeckoTerminal's newest list only covers the last ~30 minutes),
  // and analysed coins that looked half-decent, at most hourly.
  const again = await query<{ mint: string }>(`SELECT mint FROM tokens WHERE chain=$1 AND launched_at > now() - ($2 || ' hours')::interval
      AND ((status IN ('new','filtered') AND updated_at < now() - interval '20 minutes')
        OR (status IN ('analysed','qualified') AND latest_score >= $3 AND last_analysed_at < now() - interval '60 minutes'))
    ORDER BY launched_at DESC LIMIT 120`, [chain, s.maxAgeHours, RECHECK_MIN_SCORE]);
  note('recheck', again.map((r) => r.mint));

  const all = Object.keys(sources);
  const pairs = all.length ? (await safe(() => dexscreener.pairsForTokens(all, chain), `ds pairs ${chain}`)) ?? [] : [];
  const cands: { a: string; m: AggregatedMarket; misses: string[]; priority: number; early: boolean; seenBefore: boolean; netBuyers: number | null; age: number | null }[] = [];
  let filtered = 0;
  await mapLimit(all, 8, async (a) => {
    const m = aggregatePairs(a, pairs, chain);
    const g = gecko.get(a);
    const name = m?.primary.baseToken.name ?? null, symbol = m?.primary.baseToken.symbol ?? null;
    const launched = m?.pairCreatedAt ? new Date(m.pairCreatedAt).toISOString() : g?.attributes.pool_created_at ?? null;
    await query(`INSERT INTO tokens (mint, chain, name, symbol, launched_at, discovery_sources) VALUES ($1,$2,$3,$4,$5,$6)
      ON CONFLICT (mint) DO UPDATE SET discovery_sources = (SELECT ARRAY(SELECT DISTINCT unnest(tokens.discovery_sources || EXCLUDED.discovery_sources))),
        name=COALESCE(tokens.name, EXCLUDED.name), symbol=COALESCE(tokens.symbol, EXCLUDED.symbol),
        launched_at=COALESCE(tokens.launched_at, EXCLUDED.launched_at), updated_at=now()`,
      [a, chain, name, symbol, launched, sources[a]]);
    if (!m) return;  // no DexScreener market: nothing verifiable to analyse yet
    const h1 = g?.attributes.transactions?.h1;
    const netBuyers = h1 && typeof h1.buyers === 'number' && typeof h1.sellers === 'number' ? h1.buyers - h1.sellers : null;
    await query(`INSERT INTO token_snapshots (mint, price_usd, market_cap, fdv, liquidity_usd, volume_5m, volume_1h, volume_24h, buys_1h, sells_1h,
        buys_24h, sells_24h, price_change_1h, price_change_24h, net_buyers_1h, source)
      SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,'discovery' WHERE NOT EXISTS (SELECT 1 FROM token_snapshots WHERE mint=$1)`,
      [a, m.priceUsd, m.marketCap, m.fdv, m.liquidityUsd, m.volume.m5, m.volume.h1, m.volume.h24, m.buys1h, m.sells1h, m.buys24h, m.sells24h,
        m.priceChange1h, m.priceChange24h, netBuyers]);
    const prev = (await query<{ status: string; last_analysed_at: Date | null; latest_score: number | null }>(
      'SELECT status, last_analysed_at, latest_score FROM tokens WHERE mint=$1', [a]))[0];
    const seenBefore = !!prev?.last_analysed_at;
    if (seenBefore && Date.now() - new Date(prev!.last_analysed_at!).getTime() < 60 * 60_000) return;
    if (seenBefore && Number(prev!.latest_score ?? 0) < RECHECK_MIN_SCORE) return;
    if (prev && ['rejected', 'dead'].includes(prev.status)) return;
    const age = m.pairCreatedAt ? (Date.now() - m.pairCreatedAt) / 3_600_000 : null;
    const fr = applyFilters({ ageMin: age !== null ? age * 60 : null, mcap: m.marketCap, liquidity: m.liquidityUsd, vol1h: m.volume.h1, vol24h: m.volume.h24,
      holderChange1h: null, netBuyers1h: netBuyers, liquidityChange1h: null }, s);
    if (!fr.pass) {
      filtered++;
      await query(`UPDATE tokens SET status = CASE WHEN status IN ('new','filtered') THEN 'filtered' ELSE status END, status_reason=$2 WHERE mint=$1`,
        [a, fr.hardFail ?? `missed: ${fr.misses.join(', ')}`]);
      return;
    }
    const priority = Math.log10(1 + (m.volume.h1 ?? 0)) * 10 + Math.min(30, Math.max(0, netBuyers ?? 0)) + (sources[a].length - 1) * 5;
    cands.push({ a, m, misses: fr.misses, priority, early: (m.marketCap ?? Infinity) <= 30_000, seenBefore, netBuyers, age });
  });
  cands.sort((x, y) => y.priority - x.priority);
  // Same slot rules as Solana: new coins first, half of them early (≤ $30K), at most 2 re-checks unless slots are spare.
  const rechecks = cands.filter((c) => c.seenBefore).slice(0, Math.min(2, limit));
  const newOnes = cands.filter((c) => !c.seenBefore);
  const freshSlots = limit - rechecks.length;
  const early = newOnes.filter((c) => c.early).slice(0, Math.ceil(freshSlots / 2));
  const rest = newOnes.filter((c) => !early.includes(c)).slice(0, freshSlots - early.length);
  const spare = limit - early.length - rest.length - rechecks.length;
  const more = spare > 0 ? cands.filter((c) => c.seenBefore && !rechecks.includes(c)).slice(0, spare) : [];
  const chosen = [...early, ...rest, ...rechecks, ...more];

  const results: EvmScored[] = [];
  for (const c of chosen) {
    try { results.push(await analyseEvm(chain, c.a, c.m, gecko.get(c.a) ?? null, c.netBuyers, c.age, c.misses, s)); }
    catch (e) { logger.warn({ chain, token: c.a, err: (e as Error).message }, 'evm analysis failed'); }
  }
  logger.info({ chain, seen: all.length, filtered, candidates: cands.length, analysed: results.length }, 'evm sweep');
  return { seen: all.length, filtered, results };
}

async function analyseEvm(chain: EvmChain, address: string, m: AggregatedMarket, g: GtPool | null, netBuyers: number | null,
  age: number | null, misses: string[], s: Settings): Promise<EvmScored> {
  const [gp, hp] = await Promise.all([safe(() => goplus.token(chain, address), `goplus ${chain}`), safe(() => honeypotIs.check(chain, address), `honeypot ${chain}`)]);
  const { result: security, extra } = evaluateEvmSecurity({
    goplus: gp, honeypot: hp, liquidityUsd: m.liquidityUsd, buys24h: m.buys24h, sells24h: m.sells24h, vol1h: m.volume.h1,
    poolAddresses: m.pools.map((p) => p.pairAddress),
  });
  const upside = computeUpside({ marketCap: m.marketCap, fdv: m.fdv, priceUsd: m.priceUsd, liquidityUsd: m.liquidityUsd, feePct: s.feePct });
  const score = scoreToken({
    chain,
    ageHours: age, marketCap: m.marketCap, liquidityUsd: m.liquidityUsd, liquidityChange1hPct: null,
    vol5m: m.volume.m5, vol1h: m.volume.h1, vol24h: m.volume.h24, buys1h: m.buys1h, sells1h: m.sells1h,
    priceChange5m: m.priceChange5m, priceChange1h: m.priceChange1h, priceChange24h: m.priceChange24h,
    holderCount: extra.holderCount, holderChange1hPct: null, organicBuyers1h: null, netBuyers1h: netBuyers,
    organicVolumeRatio1h: null, organicScore: null, paidPromotion: m.activeBoosts > 0, security,
    narrative: null, social: null, smartMoney: null, developer: null, upside,
  });
  upside.targetOdds = score.securityOverride ? null : await targetOdds(score.total, chain);
  const name = m.primary.baseToken.name ?? gp?.token_name ?? null;
  const symbol = m.primary.baseToken.symbol ?? gp?.token_symbol ?? null;

  await query(`INSERT INTO security_reports (mint, classification, mint_authority, freeze_authority, transfer_fee_pct, lp_locked_pct, top10_pct,
      top_holder_pct, dev_pct, critical_issues, warnings, unknowns, checks_completed, raw)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
    [address, security.classification, security.mintAuthority, security.freezeAuthority, security.transferFeePct, security.lpLockedPct, security.top10Pct,
      security.topHolderPct, security.devPct, JSON.stringify(security.critical), JSON.stringify(security.warnings), JSON.stringify(security.unknowns),
      JSON.stringify(security.checks), JSON.stringify({ chain, extra })]);
  const c = score.components;
  await query(`INSERT INTO opportunity_scores (mint, total, narrative, smart_money, liquidity, on_chain, volume_accel, holders, social, technical,
      score_version, classification, verdict, security_classification, confidence, explanation, upside, passed_filters, filter_misses)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,2,$11,$12,$13,$14,$15,$16,$17,$18)`,
    [address, score.total, c.narrative.score, c.smartMoney.score, c.liquidity.score, c.onChain.score, c.volume.score, c.holders.score, c.social.score,
      c.technical.score, score.classification, score.verdict, security.classification, score.confidence,
      JSON.stringify({ chain, components: c, confidenceReasons: score.confidenceReasons, antiFomo: score.antiFomo, danger: score.danger }), JSON.stringify(upside), true, JSON.stringify(misses)]);
  const status = security.classification === 'REJECT' ? 'rejected' : score.total >= 70 ? 'qualified' : 'analysed';
  await query(`UPDATE tokens SET status=$2, status_reason=$3, latest_score=$4, latest_security=$5, last_analysed_at=now(), updated_at=now(),
      creator=COALESCE(creator,$6), name=COALESCE(name,$7), symbol=COALESCE(symbol,$8) WHERE mint=$1`,
    [address, status, security.classification === 'REJECT' ? security.critical[0] : score.classification, score.total, security.classification,
      extra.creator, name, symbol]);
  const cohort = security.classification === 'REJECT' ? 'rejected_security' : score.total >= s.alertMinScore ? 'qualified_no_alert' : 'rejected_score';
  await query(`INSERT INTO historical_performance (mint, chain, cohort, score, security_classification, verdict, entry_price, entry_mcap, entry_liquidity,
      peak_price, min_price, score_version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$7,$7,2) ON CONFLICT (mint) DO NOTHING`,
    [address, chain, cohort, score.total, security.classification, score.verdict, m.priceUsd, m.marketCap, m.liquidityUsd]);

  return { chain, address, name, symbol, market: m, gecko: g, security, extra, score, upside, ageHours: age, filterMisses: misses, netBuyers1h: netBuyers };
}

/**
 * Plain-text report for Base / BNB Chain coins. Uses the same field labels as the Solana report so the alert
 * filter (scripts/hourly-check.sh) reads both: TOKEN NAME, TICKER, MINT ADDRESS, OPPORTUNITY SCORE, SECURITY GATE, FINAL VERDICT …
 */
export function formatEvmReport(r: EvmScored): string {
  const ch = EVM_CHAINS[r.chain];
  const m = r.market, sec = r.security, x = r.extra;
  const V = '✅', U = '❔';
  const launch = m.pairCreatedAt ? new Date(m.pairCreatedAt).toISOString().replace('T', ' ').slice(0, 16) : null;
  const tax = (t: number | null) => (t === null ? `${U} UNKNOWN` : `${t.toFixed(1)}%`);
  const L: string[] = [];
  L.push(`${ch.name.toUpperCase()} COIN — MEMECOIN HUNTER`, `Time: ${new Date().toISOString().replace('T', ' ').slice(0, 19)} UTC`, `Legend: ${V} verified · ≈ estimate · ${U} unknown`, '');
  L.push(`CHAIN: ${ch.name} (to buy you need an EVM wallet such as MetaMask, plus ${ch.gas} for fees — not SOL)`);
  L.push(`TOKEN NAME: ${r.name ?? 'UNKNOWN'}`);
  L.push(`TICKER: ${r.symbol ?? 'UNKNOWN'}`);
  L.push(`MINT ADDRESS: ${r.address}`);
  L.push(`LAUNCH TIME: ${launch ? `${V} ${launch} UTC (${(r.ageHours ?? 0).toFixed(1)}h ago)` : `${U} UNKNOWN`}`, '');
  L.push(`CURRENT MARKET CAP: ${V} ${fmtUsd(m.marketCap)}`);
  L.push(`CURRENT PRICE: ${V} ${fmtUsd(m.priceUsd)}`);
  L.push(`LIQUIDITY: ${m.liquidityUsd === null ? `${U} UNKNOWN` : `${V} ${fmtUsd(m.liquidityUsd)}`}`);
  L.push(`1H VOLUME: ${V} ${fmtUsd(m.volume.h1)}`);
  L.push(`24H VOLUME: ${V} ${fmtUsd(m.volume.h24)}`);
  L.push(`HOLDER COUNT: ${x.holderCount ? `${V} ${x.holderCount}` : `${U} UNKNOWN`}`);
  L.push(`NET BUYERS 1H: ${r.netBuyers1h === null ? `${U} UNKNOWN` : `${V} ${r.netBuyers1h} (unique buyers minus sellers, GeckoTerminal; not bot-filtered)`}`, '');
  L.push(`TOP 10 HOLDER CONCENTRATION: ${sec.checks.holders === 'unknown' || sec.top10Pct === null ? `${U} UNKNOWN` : `${V} ${fmtPct(sec.top10Pct)} (excl. pools, burn and locked)`}`);
  L.push(`DEVELOPER HOLDINGS: ${sec.devPct === null ? `${U} UNKNOWN` : `${V} ${fmtPct(sec.devPct, 2)} (creator wallet)`}`);
  L.push(`CONTRACT OWNER: ${x.owner === 'UNKNOWN' ? `${U} UNKNOWN` : x.owner === 'renounced' ? `${V} renounced / no owner` : `⛔ ACTIVE (${x.ownerAddress?.slice(0, 10)}…)`}`);
  L.push(`CONTRACT CODE: ${x.openSource === null ? `${U} UNKNOWN` : x.openSource ? `${V} verified source` : '⛔ NOT verified'}${x.proxy ? ' · ⚠️ upgradeable proxy' : ''}`);
  L.push(`BUY TAX / SELL TAX: ${tax(x.buyTaxPct)} / ${tax(x.sellTaxPct)}`);
  L.push(`LIQUIDITY STATUS: ${sec.lpLockedPct === null ? `${U} LP lock/burn unverifiable` : `${sec.lpLockedPct >= 50 ? V : '⚠️'} ${sec.lpLockedPct.toFixed(0)}% LP locked/burned`}`);
  L.push(`SELL TEST (GoPlus/honeypot.is simulation, nothing traded): ${x.sellSim === 'unknown' ? `${U} no result yet` : x.sellSim === 'honeypot' ? '⛔ simulated sell FAILED' : `${V} simulated buy and sell worked (${x.sellSimSources.join(' + ')}) — this does not rule out every trap`}`);
  L.push(`CREATOR HISTORY: ${sec.checks.developer === 'ok' ? 'no honeypots by this creator found by GoPlus' : sec.checks.developer === 'issue' ? '⛔ creator made honeypots before' : `${U} UNKNOWN`}`, '');
  L.push(`SECURITY GATE: ${sec.classification === 'PASS' ? '🟢 PASS — no red flags found by these checks (not a guarantee)' : sec.classification === 'WARNING' ? '🟡 WARNING — see risks below' : '🔴 REJECT — no buy recommendation'}`);
  L.push(`OPPORTUNITY SCORE: ${r.score.total}/100 — ${r.score.classification}`);
  L.push(`SCORE CEILING: ${EVM_MAX_SCORE}/100 is the most any ${ch.name} coin can score here (smart-money, narrative and organic-flow data only exist for Solana)`);
  L.push(`RESEARCH CONFIDENCE: ${r.score.confidence}${r.score.confidenceReasons.length ? ` (${r.score.confidenceReasons.join('; ')})` : ''}`, '');
  L.push(dangerLine(r.score.danger), '');
  if (r.score.antiFomo) L.push(`ANTI-FOMO: ⏳ ${r.score.antiFomo} — not an early entry`, '');
  L.push('SCORE BREAKDOWN:');
  for (const [k, c] of Object.entries(r.score.components)) {
    const pos = c.reasons.filter((y) => y.startsWith('+'));
    const zero = c.reasons.find((y) => y.startsWith('0 '));
    const why = pos.length ? pos.map((y) => y.replace(/^\+[\d.]+ /, '')).join('; ') : zero ? zero.slice(2) : '';
    L.push(`• ${LABELS[k as ComponentKey] ?? k} ${c.score}/${c.max}${why ? `: ${why}` : ''}`);
  }
  L.push('• Note: smart-money wallets, narratives, Jupiter organic flow and X data are Solana-only or unavailable here, so those parts score 0.', '');
  L.push('POTENTIAL UPSIDE (≈ theoretical market-cap multiples vs executable value of $50 after fees, slippage & exit impact):');
  if (r.upside.available) {
    for (const sc of r.upside.scenarios) {
      const p50 = sc.positions.find((p) => p.invest === 50)!;
      L.push(`${sc.multiple}X: mcap ${fmtUsd(sc.targetMarketCap)} · $50 → ${fmtUsd(p50.executableValue)} executable (theoretical ${fmtUsd(p50.theoreticalValue)})`);
    }
    const o = r.upside.targetOdds;
    if (o?.sufficient) L.push(`How often similar ${ch.name} coins hit targets within 7 days (${o.n} logged): ` + o.rows.map((y) => `${y.multiple}x: ${y.hitPct}%`).join(' · ') + (o.ruggedPct !== null ? ` · died/rugged: ${o.ruggedPct}%` : ''));
    else L.push(`Chance of hitting 2x/5x/10x: INSUFFICIENT DATA (${o?.n ?? 0} of ${o?.needed ?? 30} logged similar ${ch.name} coins needed)`);
  } else L.push(`${U} Not computable: ${r.upside.reason}`);
  L.push('', 'RISKS:');
  for (const y of sec.critical) L.push(`⛔ ${y}`);
  for (const y of sec.warnings) L.push(`⚠️ ${y}`);
  for (const y of sec.unknowns) L.push(`❔ ${y}`);
  if (r.filterMisses.length) L.push(`📏 Outside configured filters: ${r.filterMisses.join(', ')}`);
  L.push('• Memecoins are extremely volatile; most go to zero. Nothing here is rug-proof or a guarantee.', '');
  L.push(`FINAL VERDICT: ${r.score.verdict}`, '');
  L.push('RESEARCH LINKS:');
  L.push(`• DexScreener: https://dexscreener.com/${r.chain}/${r.address}`);
  L.push(`• Explorer: ${ch.explorer}${r.address}`);
  L.push(`• GoPlus: https://gopluslabs.io/token-security/${ch.id}/${r.address}`);
  const tw = m.socials.find((y) => y.type === 'twitter')?.url, web = m.websites[0]?.url;
  if (tw) L.push(`• X / Twitter (project-supplied link, unverified): ${tw}`);
  if (web) L.push(`• Website (project-supplied link, unverified): ${web}`);
  L.push('', 'Research only. No trade has been or will be executed. You decide.');
  return L.join('\n');
}
