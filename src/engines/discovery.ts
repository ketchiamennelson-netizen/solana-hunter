import { query } from '../db/pool.js';
import { jupiter, type JupToken } from '../providers/jupiter.js';
import { dexscreener } from '../providers/dexscreener.js';
import { safe } from '../lib/http.js';
import { logger } from '../lib/logger.js';
import { mapLimit } from '../lib/util.js';
import type { Settings } from '../config/settings.js';

export interface FilterResult { pass: boolean; hardFail: string | null; misses: string[] }

export interface FilterMetrics {
  ageMin: number | null; mcap: number | null; liquidity: number | null; vol1h: number | null; vol24h: number | null;
  holderChange1h: number | null; netBuyers1h: number | null; liquidityChange1h: number | null;
}

/**
 * Soft discovery filters. A token may miss up to `exceptionTolerance` soft thresholds and still be analysed
 * (the intelligence engines then decide). Hard failures (way outside the window) are skipped.
 * Security checks are NEVER bypassed — they happen later regardless.
 */
export function applyFilters(m: FilterMetrics, s: Settings): FilterResult {
  const misses: string[] = [];
  if (m.ageMin === null) misses.push('age unknown');
  else if (m.ageMin < s.minAgeMin) return { pass: false, hardFail: `too young (${m.ageMin.toFixed(0)}m) — will re-check later`, misses };
  else if (m.ageMin > s.maxAgeHours * 60 * 2) return { pass: false, hardFail: 'far older than age window', misses };
  else if (m.ageMin > s.maxAgeHours * 60) misses.push(`age ${(m.ageMin / 60).toFixed(0)}h > ${s.maxAgeHours}h`);

  if (m.mcap === null) misses.push('market cap unknown');
  else if (m.mcap > s.maxMcap * 3) return { pass: false, hardFail: `market cap $${Math.round(m.mcap)} far above window`, misses };
  else if (m.mcap < s.minMcap * 0.5) return { pass: false, hardFail: `market cap $${Math.round(m.mcap)} far below window`, misses };
  else if (m.mcap < s.minMcap) misses.push(`mcap below $${s.minMcap}`);
  else if (m.mcap > s.maxMcap) misses.push(`mcap above $${s.maxMcap}`);

  if (m.liquidity === null) misses.push('liquidity unknown');
  else if (m.liquidity < s.minLiquidity * 0.5) return { pass: false, hardFail: `liquidity $${Math.round(m.liquidity)} too thin`, misses };
  else if (m.liquidity < s.minLiquidity) misses.push(`liquidity below $${s.minLiquidity}`);

  if (m.vol1h === null || m.vol1h < s.minVol1h) misses.push(`1h volume below $${s.minVol1h}`);
  if (m.vol24h !== null && m.vol24h < s.minVol24h) misses.push(`24h volume below $${s.minVol24h}`);
  if (m.holderChange1h !== null && m.holderChange1h < 0) misses.push('holder count falling');
  if (m.netBuyers1h !== null && m.netBuyers1h <= 0) misses.push('no net buyers');
  if (m.liquidityChange1h !== null && m.liquidityChange1h < -20) misses.push('liquidity declining');

  return { pass: misses.length <= s.exceptionTolerance, hardFail: null, misses };
}

export function jupMetrics(j: JupToken): FilterMetrics {
  const created = j.firstPool?.createdAt ?? j.createdAt;
  const s1 = j.stats1h, s24 = j.stats24h;
  return {
    ageMin: created ? (Date.now() - Date.parse(created)) / 60_000 : null,
    mcap: j.mcap ?? null, liquidity: j.liquidity ?? null,
    vol1h: s1 ? (s1.buyVolume ?? 0) + (s1.sellVolume ?? 0) : null,
    vol24h: s24 ? (s24.buyVolume ?? 0) + (s24.sellVolume ?? 0) : null,
    holderChange1h: s1?.holderChange ?? null, netBuyers1h: s1?.numNetBuyers ?? null, liquidityChange1h: s1?.liquidityChange ?? null,
  };
}

/**
 * Discovery sweep. Sources: Jupiter recent launches (incl. pump.fun / launchpads, graduated/migrated pools),
 * Jupiter trending/organic/traded rankings, DexScreener new token profiles and boosts.
 * Also re-checks previously-seen young tokens that have now matured into the age window.
 */
const RECHECK_SLOTS = 3;
const RECHECK_MIN_MS = 60 * 60_000;
const RECHECK_MIN_SCORE = 30;

export async function discoverySweep(s: Settings, maxCandidates: number) {
  const sources: Record<string, string[]> = {};
  const note = (src: string, mints: string[]) => { for (const m of mints) (sources[m] ??= []).push(src); };

  const [recent, trending5m, trending, organic, traded, profiles, boosts] = await Promise.all([
    safe(() => jupiter.recent(), 'jup recent'),
    safe(() => jupiter.top('toptrending', '5m', 100), 'jup trending 5m'),
    safe(() => jupiter.top('toptrending', '1h', 100), 'jup trending'),
    safe(() => jupiter.top('toporganicscore', '1h', 100), 'jup organic'),
    safe(() => jupiter.top('toptraded', '1h', 100), 'jup traded'),
    safe(() => dexscreener.latestProfiles(), 'ds profiles'),
    safe(() => dexscreener.latestBoosts(), 'ds boosts'),
  ]);
  const jupMap = new Map<string, JupToken>();
  for (const [src, list] of [['jupiter_recent', recent], ['jupiter_trending_5m', trending5m], ['jupiter_trending', trending], ['jupiter_organic', organic], ['jupiter_traded', traded]] as const) {
    if (!list) continue;
    note(src, list.map((t) => t.id));
    for (const t of list) jupMap.set(t.id, t);
  }
  const dsSol = (x: typeof profiles) => (x ?? []).filter((p) => p.chainId === 'solana');
  note('dexscreener_profile', dsSol(profiles).map((p) => p.tokenAddress));
  note('dexscreener_boost', dsSol(boosts).map((p) => p.tokenAddress));
  const descriptions = new Map(dsSol(profiles).concat(dsSol(boosts)).map((p) => [p.tokenAddress, p.description ?? null]));

  // Matured re-checks: tokens seen earlier that were too young or filtered, now inside the window.
  const matured = await query<{ mint: string }>(`SELECT mint FROM tokens
    WHERE chain='solana' AND status IN ('new','filtered') AND launched_at BETWEEN now() - ($1 || ' hours')::interval AND now() - ($2 || ' minutes')::interval
      AND (last_analysed_at IS NULL OR last_analysed_at < now() - interval '20 minutes')
    ORDER BY launched_at DESC LIMIT 200`, [s.maxAgeHours, s.minAgeMin]);
  note('recheck', matured.map((r) => r.mint));

  const allMints = Object.keys(sources);
  // Fill in Jupiter data for mints we only know from DexScreener / re-checks
  const missing = allMints.filter((m) => !jupMap.has(m));
  const fetched = missing.length ? (await safe(() => jupiter.byMints(missing), 'jup byMints')) ?? [] : [];
  for (const t of fetched) jupMap.set(t.id, t);

  const candidates: { mint: string; priority: number; misses: string[]; early: boolean; seenBefore: boolean }[] = [];
  let filtered = 0;
  await mapLimit(allMints, 8, async (mint) => {
    const j = jupMap.get(mint);
    await query(`INSERT INTO tokens (mint, name, symbol, launchpad, creator, launched_at, description, discovery_sources)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
      ON CONFLICT (mint) DO UPDATE SET discovery_sources = (SELECT ARRAY(SELECT DISTINCT unnest(tokens.discovery_sources || EXCLUDED.discovery_sources))),
        description = COALESCE(tokens.description, EXCLUDED.description), name=COALESCE(tokens.name, EXCLUDED.name),
        symbol=COALESCE(tokens.symbol, EXCLUDED.symbol), creator=COALESCE(tokens.creator, EXCLUDED.creator),
        launched_at=COALESCE(tokens.launched_at, EXCLUDED.launched_at), updated_at=now()`,
      [mint, j?.name ?? null, j?.symbol ?? null, j?.launchpad ?? null, j?.dev ?? null, j?.firstPool?.createdAt ?? j?.createdAt ?? null,
        descriptions.get(mint) ?? null, sources[mint]]);
    if (!j) return;
    // Point-in-time snapshot at first detection, for every token including filtered ones (spec v2 §10). Never updated.
    const s1 = j.stats1h, s24 = j.stats24h;
    await query(`INSERT INTO token_snapshots (mint, price_usd, market_cap, fdv, liquidity_usd, volume_1h, volume_24h, buys_1h, sells_1h,
        price_change_1h, holder_count, holder_change_1h, organic_buyers_1h, net_buyers_1h, organic_score, source)
      SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,'discovery'
      WHERE NOT EXISTS (SELECT 1 FROM token_snapshots WHERE mint=$1)`,
      [mint, j.usdPrice ?? null, j.mcap ?? null, j.fdv ?? null, j.liquidity ?? null,
        s1 ? (s1.buyVolume ?? 0) + (s1.sellVolume ?? 0) : null, s24 ? (s24.buyVolume ?? 0) + (s24.sellVolume ?? 0) : null,
        s1?.numBuys ?? null, s1?.numSells ?? null, s1?.priceChange ?? null, j.holderCount ?? null, s1?.holderChange ?? null,
        s1?.numOrganicBuyers ?? null, s1?.numNetBuyers ?? null, j.organicScore ?? null]);
    const already = (await query<{ status: string; last_analysed_at: Date | null; latest_score: number | null }>(
      'SELECT status, last_analysed_at, latest_score FROM tokens WHERE mint=$1', [mint]))[0];
    const seenBefore = !!already?.last_analysed_at;
    // Re-checks: at most hourly, and only for coins that already looked half-decent (they may cross the WATCH line).
    if (seenBefore && Date.now() - new Date(already!.last_analysed_at!).getTime() < RECHECK_MIN_MS) return;
    if (seenBefore && Number(already!.latest_score ?? 0) < RECHECK_MIN_SCORE) return;
    if (already && ['rejected', 'dead'].includes(already.status)) return;
    const fr = applyFilters(jupMetrics(j), s);
    if (!fr.pass) {
      filtered++;
      await query(`UPDATE tokens SET status = CASE WHEN status IN ('new','filtered') THEN 'filtered' ELSE status END, status_reason=$2 WHERE mint=$1`,
        [mint, fr.hardFail ?? `missed: ${fr.misses.join(', ')}`]);
      return;
    }
    const priority = (j.organicScore ?? 0) + Math.min(50, (j.stats1h?.numOrganicBuyers ?? 0)) + (sources[mint].length - 1) * 5;
    candidates.push({ mint, priority, misses: fr.misses, early: (j.mcap ?? Infinity) <= 30_000, seenBefore });
  });
  candidates.sort((a, b) => b.priority - a.priority);
  // Spec v2: find coins early. Half the slots go to the best candidates still at or under $30K market cap,
  // which the organic-score priority would otherwise crowd out with bigger, busier coins.
  // New coins first: re-checks of coins already analysed get at most RECHECK_SLOTS places, so the same popular coins
  // do not crowd out fresh ones (seen 19 Dec: the same 4-5 coins filled most slots in every scan).
  const rechecks = candidates.filter((c) => c.seenBefore).slice(0, Math.min(RECHECK_SLOTS, maxCandidates));
  const fresh = candidates.filter((c) => !c.seenBefore);
  const freshSlots = maxCandidates - Math.min(rechecks.length, RECHECK_SLOTS);
  const earlyPick = fresh.filter((c) => c.early).slice(0, Math.ceil(freshSlots / 2));
  const freshRest = fresh.filter((c) => !earlyPick.includes(c)).slice(0, freshSlots - earlyPick.length);
  // Unused fresh slots go to further re-checks rather than staying empty.
  const spare = maxCandidates - earlyPick.length - freshRest.length - rechecks.length;
  const moreRechecks = spare > 0 ? candidates.filter((c) => c.seenBefore && !rechecks.includes(c)).slice(0, spare) : [];
  const rest = [...freshRest, ...rechecks, ...moreRechecks];
  const chosen = [...earlyPick, ...rest];
  logger.info({ seen: allMints.length, filtered, candidates: candidates.length, chosen: chosen.length }, 'discovery sweep');
  return { seen: allMints.length, filtered, chosen };
}
