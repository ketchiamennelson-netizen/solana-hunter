import { registerProvider, requestJson } from '../lib/http.js';

/**
 * Free, keyless data sources for Base and BNB Chain (21 Dec):
 * - GeckoTerminal: newest pools per network (30 calls/min public limit).
 * - GoPlus token security: contract risks, buy/sell tax from its own simulation, holders, LP lock.
 * - honeypot.is: a second, independent buy+sell simulation (often has no data for pools under about an hour old).
 */
registerProvider('geckoterminal', { rps: 0.4, burst: 2 });
registerProvider('goplus', { rps: 0.5, burst: 2 });
registerProvider('honeypot_is', { rps: 0.5, burst: 2 });

export type EvmChain = 'base' | 'bsc';
export const EVM_CHAINS: Record<EvmChain, { id: number; gecko: string; name: string; gas: string; explorer: string }> = {
  base: { id: 8453, gecko: 'base', name: 'Base', gas: 'ETH on Base', explorer: 'https://basescan.org/token/' },
  bsc: { id: 56, gecko: 'bsc', name: 'BNB Chain', gas: 'BNB on BNB Chain', explorer: 'https://bscscan.com/token/' },
};
export const isEvmChain = (c: string): c is EvmChain => c in EVM_CHAINS;

interface GtTx { buys: number; sells: number; buyers?: number; sellers?: number }
export interface GtPool {
  id: string;
  attributes: {
    name: string; address: string; pool_created_at: string; fdv_usd: string | null; market_cap_usd: string | null;
    reserve_in_usd: string | null; base_token_price_usd: string | null;
    price_change_percentage?: Partial<Record<'m5' | 'h1' | 'h6' | 'h24', string>>;
    transactions?: Partial<Record<'m5' | 'h1' | 'h6' | 'h24', GtTx>>;
    volume_usd?: Partial<Record<'m5' | 'h1' | 'h6' | 'h24', string>>;
  };
  relationships: { base_token: { data: { id: string } }; quote_token: { data: { id: string } }; dex: { data: { id: string } } };
}

const GT = 'https://api.geckoterminal.com/api/v2';
const GT_HEADERS = { accept: 'application/json;version=20230302' };

export const geckoterminal = {
  /** Newest pools, page by page; keeps what it got if a later page is rate-limited (the public limit is shared). */
  async newPools(chain: EvmChain, pages = 3): Promise<GtPool[]> {
    const out: GtPool[] = [];
    for (let p = 1; p <= pages; p++) {
      let r: { data: GtPool[] } | null = null;
      try { r = await requestJson<{ data: GtPool[] }>('geckoterminal', `${GT}/networks/${EVM_CHAINS[chain].gecko}/new_pools?page=${p}`, { headers: GT_HEADERS, retries: 2 }); }
      catch (e) { if (!out.length) throw e; break; }
      if (!r?.data?.length) break;
      out.push(...r.data);
    }
    return out;
  },
  trendingPools: (chain: EvmChain) =>
    requestJson<{ data: GtPool[] }>('geckoterminal', `${GT}/networks/${EVM_CHAINS[chain].gecko}/trending_pools?page=1`, { headers: GT_HEADERS }).then((r) => r?.data ?? []),
};
/** "base_0xabc…" → "0xabc…" (lowercase). */
export const gtTokenAddress = (id: string) => id.slice(id.indexOf('_') + 1).toLowerCase();

/** GoPlus returns every flag as a string: "1"/"0", fractions such as "0.05" for 5%, or "" when it could not tell. */
export interface GoPlusHolder { address: string; tag?: string; is_contract?: number; percent?: string; is_locked?: number }
export interface GoPlusToken {
  token_name?: string; token_symbol?: string; total_supply?: string; holder_count?: string;
  is_open_source?: string; is_proxy?: string; is_mintable?: string; owner_address?: string; creator_address?: string;
  owner_percent?: string; creator_percent?: string; can_take_back_ownership?: string; owner_change_balance?: string;
  hidden_owner?: string; selfdestruct?: string; external_call?: string;
  buy_tax?: string; sell_tax?: string; transfer_tax?: string; cannot_buy?: string; cannot_sell_all?: string;
  slippage_modifiable?: string; personal_slippage_modifiable?: string; is_honeypot?: string; transfer_pausable?: string;
  is_blacklisted?: string; is_whitelisted?: string; is_anti_whale?: string; anti_whale_modifiable?: string; trading_cooldown?: string;
  honeypot_with_same_creator?: string; is_in_dex?: string;
  holders?: GoPlusHolder[]; lp_holders?: GoPlusHolder[]; lp_holder_count?: string;
  dex?: { name?: string; liquidity_type?: string; liquidity?: string; pair?: string; pool_manager?: string }[];
}

export const goplus = {
  async token(chain: EvmChain, address: string): Promise<GoPlusToken | null> {
    const r = await requestJson<{ code: number; result?: Record<string, GoPlusToken> }>('goplus',
      `https://api.gopluslabs.io/api/v1/token_security/${EVM_CHAINS[chain].id}?contract_addresses=${address}`, { timeoutMs: 30_000 });
    // code 1 = complete; 2/3 = partial data (normal for new tokens). Missing fields stay UNKNOWN downstream.
    if (!r || !r.result) return null;
    const t = r.result[address.toLowerCase()] ?? Object.values(r.result)[0];
    return t && Object.keys(t).length ? t : null;
  },
};

export interface HoneypotIs {
  summary?: { risk?: string; riskLevel?: number; flags?: { flag?: string; description?: string; severity?: string }[] };
  simulationSuccess?: boolean;
  simulationError?: string;
  honeypotResult?: { isHoneypot?: boolean; honeypotReason?: string };
  simulationResult?: { buyTax?: number; sellTax?: number; transferTax?: number };
  contractCode?: { openSource?: boolean; isProxy?: boolean };
}

export const honeypotIs = {
  /** null = no data (404 "pair not found" is normal for young pools). */
  check: (chain: EvmChain, address: string) =>
    requestJson<HoneypotIs>('honeypot_is', `https://api.honeypot.is/v2/IsHoneypot?address=${address}&chainID=${EVM_CHAINS[chain].id}`,
      { okStatuses: [400, 404], timeoutMs: 30_000 }),
};
