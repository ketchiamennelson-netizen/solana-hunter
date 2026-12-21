import { registerProvider, requestJson } from '../lib/http.js';

// DexScreener public API: 60 req/min for profile/boost endpoints, 300 req/min for pairs/tokens.
registerProvider('dexscreener', { rps: 4, burst: 6 });
const BASE = 'https://api.dexscreener.com';

export interface DsPair {
  chainId: string; dexId: string; url: string; pairAddress: string;
  baseToken: { address: string; name: string; symbol: string };
  quoteToken: { address: string; name: string; symbol: string };
  priceUsd?: string;
  txns?: Record<'m5' | 'h1' | 'h6' | 'h24', { buys: number; sells: number }>;
  volume?: Partial<Record<'m5' | 'h1' | 'h6' | 'h24', number>>;
  priceChange?: Partial<Record<'m5' | 'h1' | 'h6' | 'h24', number>>;
  liquidity?: { usd?: number; base?: number; quote?: number };
  fdv?: number; marketCap?: number; pairCreatedAt?: number;
  info?: { websites?: { url: string }[]; socials?: { type: string; url: string }[] };
  boosts?: { active?: number };
}

export interface DsProfile {
  chainId: string; tokenAddress: string; url: string; description?: string;
  links?: { type?: string; label?: string; url: string }[];
  totalAmount?: number; amount?: number;
}

export const dexscreener = {
  latestProfiles: () => requestJson<DsProfile[]>('dexscreener', `${BASE}/token-profiles/latest/v1`),
  latestBoosts: () => requestJson<DsProfile[]>('dexscreener', `${BASE}/token-boosts/latest/v1`),
  topBoosts: () => requestJson<DsProfile[]>('dexscreener', `${BASE}/token-boosts/top/v1`),
  /** Up to 30 mints per call. Returns all Solana pairs for those tokens. */
  async pairsForTokens(mints: string[], chain = 'solana'): Promise<DsPair[]> {
    const out: DsPair[] = [];
    for (let i = 0; i < mints.length; i += 30) {
      const chunk = mints.slice(i, i + 30);
      const r = await requestJson<DsPair[]>('dexscreener', `${BASE}/tokens/v1/${chain}/${chunk.join(',')}`);
      if (r) out.push(...r);
    }
    return out;
  },
  search: (q: string) => requestJson<{ pairs: DsPair[] }>('dexscreener', `${BASE}/latest/dex/search?q=${encodeURIComponent(q)}`),
};

/** Aggregate a token's pairs: primary pair = deepest liquidity; liquidity/volume summed across pools where token is base. */
export function aggregatePairs(mint: string, pairs: DsPair[], chain = 'solana') {
  // EVM addresses are case-insensitive (DexScreener returns checksummed ones); Solana mints are case-sensitive.
  const same = (a: string) => (chain === 'solana' ? a === mint : a.toLowerCase() === mint.toLowerCase());
  const own = pairs.filter((p) => p.chainId === chain && same(p.baseToken.address));
  if (!own.length) return null;
  own.sort((a, b) => (b.liquidity?.usd ?? 0) - (a.liquidity?.usd ?? 0));
  const primary = own[0];
  const sum = (f: (p: DsPair) => number | undefined) => own.reduce((s, p) => s + (f(p) ?? 0), 0);
  return {
    primary,
    pools: own,
    priceUsd: primary.priceUsd ? Number(primary.priceUsd) : null,
    marketCap: primary.marketCap ?? primary.fdv ?? null,
    fdv: primary.fdv ?? null,
    // Launchpad bonding curves (e.g. pump.fun before graduation) have no LP, and DexScreener reports no liquidity
    // for them. That is "unknown here", not $0: callers fall back to Jupiter's curve liquidity.
    liquidityUsd: own.some((p) => typeof p.liquidity?.usd === 'number') ? sum((p) => p.liquidity?.usd) : null,
    bondingCurve: own.every((p) => typeof p.liquidity?.usd !== 'number'),
    volume: { m5: sum((p) => p.volume?.m5), h1: sum((p) => p.volume?.h1), h6: sum((p) => p.volume?.h6), h24: sum((p) => p.volume?.h24) },
    buys1h: sum((p) => p.txns?.h1?.buys), sells1h: sum((p) => p.txns?.h1?.sells),
    buys24h: sum((p) => p.txns?.h24?.buys), sells24h: sum((p) => p.txns?.h24?.sells),
    priceChange5m: primary.priceChange?.m5 ?? null,
    priceChange1h: primary.priceChange?.h1 ?? null,
    priceChange24h: primary.priceChange?.h24 ?? null,
    pairCreatedAt: own.reduce<number | null>((m, p) => (p.pairCreatedAt && (!m || p.pairCreatedAt < m) ? p.pairCreatedAt : m), null),
    activeBoosts: own.reduce((m, p) => Math.max(m, p.boosts?.active ?? 0), 0),
    socials: primary.info?.socials ?? [],
    websites: primary.info?.websites ?? [],
  };
}
export type AggregatedMarket = NonNullable<ReturnType<typeof aggregatePairs>>;
