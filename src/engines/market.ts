import { query } from '../db/pool.js';
import { dexscreener, aggregatePairs, type AggregatedMarket } from '../providers/dexscreener.js';
import { jupiter, type JupToken } from '../providers/jupiter.js';
import { safe } from '../lib/http.js';

export interface MarketData { market: AggregatedMarket | null; jup: JupToken | null }

/** Fetch market data for a token and persist a snapshot + pools. */
export async function collectMarket(mint: string): Promise<MarketData> {
  const [pairs, jups] = await Promise.all([
    safe(() => dexscreener.pairsForTokens([mint]), 'ds pairs'),
    safe(() => jupiter.search(mint), 'jup search'),
  ]);
  const market = pairs ? aggregatePairs(mint, pairs) : null;
  const jup = jups?.find((j) => j.id === mint) ?? null;
  await persistMarket(mint, market, jup);
  return { market, jup };
}

export async function persistMarket(mint: string, market: AggregatedMarket | null, jup: JupToken | null) {
  if (!market && !jup) return;
  const s1 = jup?.stats1h;
  const totalVol1h = s1 ? (s1.buyVolume ?? 0) + (s1.sellVolume ?? 0) : 0;
  const organicRatio = s1 && totalVol1h > 0 ? ((s1.buyOrganicVolume ?? 0) + (s1.sellOrganicVolume ?? 0)) / totalVol1h : null;
  const twitter = jup?.twitter ?? market?.socials.find((s) => s.type === 'twitter')?.url ?? null;
  const telegram = jup?.telegram ?? market?.socials.find((s) => s.type === 'telegram')?.url ?? null;
  const website = jup?.website ?? market?.websites[0]?.url ?? null;
  const launchedAt = jup?.firstPool?.createdAt ?? jup?.createdAt ?? (market?.pairCreatedAt ? new Date(market.pairCreatedAt).toISOString() : null);

  await query(`INSERT INTO tokens (mint, name, symbol, decimals, token_program, launchpad, twitter_url, website_url, telegram_url, launched_at, creator)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
    ON CONFLICT (mint) DO UPDATE SET name=COALESCE(EXCLUDED.name,tokens.name), symbol=COALESCE(EXCLUDED.symbol,tokens.symbol),
      decimals=COALESCE(EXCLUDED.decimals,tokens.decimals), token_program=COALESCE(EXCLUDED.token_program,tokens.token_program),
      launchpad=COALESCE(EXCLUDED.launchpad,tokens.launchpad), twitter_url=COALESCE(EXCLUDED.twitter_url,tokens.twitter_url),
      website_url=COALESCE(EXCLUDED.website_url,tokens.website_url), telegram_url=COALESCE(EXCLUDED.telegram_url,tokens.telegram_url),
      launched_at=COALESCE(tokens.launched_at,EXCLUDED.launched_at), creator=COALESCE(tokens.creator,EXCLUDED.creator), updated_at=now()`,
    [mint, jup?.name ?? market?.primary.baseToken.name ?? null, jup?.symbol ?? market?.primary.baseToken.symbol ?? null, jup?.decimals ?? null,
      jup?.tokenProgram ?? null, jup?.launchpad ?? null, twitter, website, telegram, launchedAt, jup?.dev ?? null]);

  await query(`INSERT INTO token_snapshots (mint, price_usd, market_cap, fdv, liquidity_usd, volume_5m, volume_1h, volume_6h, volume_24h,
      buys_1h, sells_1h, buys_24h, sells_24h, price_change_1h, price_change_24h, holder_count, holder_change_1h, traders_1h,
      organic_buyers_1h, organic_volume_ratio_1h, net_buyers_1h, organic_score, source)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23)`,
    [mint, market?.priceUsd ?? jup?.usdPrice ?? null, market?.marketCap ?? jup?.mcap ?? null, market?.fdv ?? jup?.fdv ?? null,
      market?.liquidityUsd ?? jup?.liquidity ?? null, market?.volume.m5 ?? null, market?.volume.h1 ?? totalVol1h ?? null,
      market?.volume.h6 ?? null, market?.volume.h24 ?? null, market?.buys1h ?? s1?.numBuys ?? null, market?.sells1h ?? s1?.numSells ?? null,
      market?.buys24h ?? null, market?.sells24h ?? null, market?.priceChange1h ?? s1?.priceChange ?? null, market?.priceChange24h ?? null,
      jup?.holderCount ?? null, s1?.holderChange ?? null, s1?.numTraders ?? null, s1?.numOrganicBuyers ?? null, organicRatio,
      s1?.numNetBuyers ?? null, jup?.organicScore ?? null, market && jup ? 'dexscreener+jupiter' : market ? 'dexscreener' : 'jupiter']);

  for (const p of market?.pools ?? []) {
    await query(`INSERT INTO liquidity_pools (pool_address, mint, dex, quote_symbol, quote_mint, liquidity_usd, created_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (pool_address) DO UPDATE SET liquidity_usd=EXCLUDED.liquidity_usd, updated_at=now()`,
      [p.pairAddress, mint, p.dexId, p.quoteToken.symbol, p.quoteToken.address, p.liquidity?.usd ?? null, p.pairCreatedAt ? new Date(p.pairCreatedAt) : null]);
  }
  if (market?.activeBoosts) {
    await query(`INSERT INTO social_signals (mint, source, paid_promotion, value) VALUES ($1,'dexscreener_boost',true,$2)`, [mint, market.activeBoosts]);
  }
}

export async function latestSnapshots(mint: string, n = 2) {
  return query<any>('SELECT * FROM token_snapshots WHERE mint=$1 ORDER BY taken_at DESC LIMIT $2', [mint, n]);
}
