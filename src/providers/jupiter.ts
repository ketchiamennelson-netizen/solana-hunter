import { registerProvider, requestJson } from '../lib/http.js';

// Jupiter lite API (keyless). Conservative rate.
registerProvider('jupiter', { rps: 0.5, burst: 2 }); // lite API rate-limits aggressively (429 observed at ~1 rps)
const BASE = 'https://lite-api.jup.ag/tokens/v2';

export interface JupStats {
  priceChange?: number; holderChange?: number; liquidityChange?: number; volumeChange?: number;
  buyVolume?: number; sellVolume?: number; buyOrganicVolume?: number; sellOrganicVolume?: number;
  numBuys?: number; numSells?: number; numTraders?: number; numOrganicBuyers?: number; numNetBuyers?: number;
}
export interface JupToken {
  id: string; name: string; symbol: string; decimals: number;
  twitter?: string; website?: string; telegram?: string;
  dev?: string; circSupply?: number; totalSupply?: number; tokenProgram?: string;
  launchpad?: string; graduatedPool?: string; graduatedAt?: string;
  holderCount?: number; fdv?: number; mcap?: number; usdPrice?: number; liquidity?: number;
  stats5m?: JupStats; stats1h?: JupStats; stats6h?: JupStats; stats24h?: JupStats;
  firstPool?: { id: string; createdAt: string };
  audit?: { mintAuthorityDisabled?: boolean; freezeAuthorityDisabled?: boolean; topHoldersPercentage?: number; devBalancePercentage?: number; devMints?: number; isSus?: boolean };
  organicScore?: number; organicScoreLabel?: string; isVerified?: boolean; tags?: string[];
  createdAt?: string;
}

export const jupiter = {
  recent: () => requestJson<JupToken[]>('jupiter', `${BASE}/recent`),
  top: (category: 'toptrending' | 'toptraded' | 'toporganicscore', interval: '5m' | '1h' | '6h' | '24h', limit = 100) =>
    requestJson<JupToken[]>('jupiter', `${BASE}/${category}/${interval}?limit=${limit}`),
  /** search by mint(s) (comma separated, max 100) or text */
  search: (q: string) => requestJson<JupToken[]>('jupiter', `${BASE}/search?query=${encodeURIComponent(q)}`),
  async byMints(mints: string[]): Promise<JupToken[]> {
    const out: JupToken[] = [];
    for (let i = 0; i < mints.length; i += 100) {
      const r = await jupiter.search(mints.slice(i, i + 100).join(','));
      if (r) out.push(...r);
    }
    return out;
  },
};

// Swap QUOTES only (read-only price lookups). This system never builds, signs or sends a swap.
registerProvider('jupiter_quote', { rps: 0.5, burst: 2 });
export interface JupQuote { inAmount: string; outAmount: string; priceImpactPct: string; routePlan?: { swapInfo?: { label?: string } }[] }
export const SOL_MINT = 'So11111111111111111111111111111111111111112';
/** Returns null on "no route / not tradable" (HTTP 400), throws when the API itself is unavailable. */
export const jupiterQuote = (inputMint: string, outputMint: string, amount: string, slippageBps = 2000) =>
  requestJson<JupQuote>('jupiter_quote',
    `https://lite-api.jup.ag/swap/v1/quote?inputMint=${inputMint}&outputMint=${outputMint}&amount=${amount}&slippageBps=${slippageBps}`,
    { okStatuses: [400] });
