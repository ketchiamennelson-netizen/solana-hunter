import type { RcReport } from '../src/providers/rugcheck.js';
import type { AggregatedMarket } from '../src/providers/dexscreener.js';
import type { JupToken } from '../src/providers/jupiter.js';

export const MINT = '3D4uB96U3ieoC6VcscDDSq1LmikkgsiRqujfNYvhpump';
export const POOL = 'GuQsbRtgjucbFG21wyvHMAC9zTPSdPJsHS96XoLHt2Rt';

/** Shape captured from a real RugCheck report (inactive extensions are null/false). */
export function rug(over: Partial<RcReport> = {}): RcReport {
  return {
    mint: MINT, tokenProgram: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb', creator: 'Creator1111111111111111111111111111111111111', creatorBalance: 0,
    token: { supply: 1_000_000_000_000_000, decimals: 6, mintAuthority: null, freezeAuthority: null },
    token_extensions: { nonTransferable: false, transferFeeConfig: null, defaultAccountState: null, permanentDelegate: null, transferHook: null,
      confidentialTransferMint: null, mintCloseAuthority: null, pausableConfig: null, metadataPointer: { authority: null, metadataAddress: MINT } },
    tokenMeta: { mutable: false },
    topHolders: [
      { address: 'poolvault', owner: POOL, pct: 7.7, uiAmount: 1, insider: false },
      ...Array.from({ length: 12 }, (_, i) => ({ address: `acct${i}`, owner: `Wallet${i}`, pct: 1.5, uiAmount: 1, insider: false })),
    ],
    mintAuthority: null, freezeAuthority: null, risks: [], score: 1, score_normalised: 1,
    markets: [{ pubkey: POOL, marketType: 'pump_fun_amm', mintA: MINT, mintB: 'So11111111111111111111111111111111111111112', lp: { lpLockedPct: 100, quoteUSD: 25_000, baseUSD: 25_000 } }],
    totalHolders: 5000, rugged: false, transferFee: { pct: 0, maxAmount: 0, authority: '11111111111111111111111111111111' },
    insiderNetworks: [], ...over,
  };
}

export function market(over: Partial<AggregatedMarket> = {}): AggregatedMarket {
  return {
    primary: { pairAddress: POOL } as any, pools: [{ pairAddress: POOL } as any],
    priceUsd: 0.0002, marketCap: 200_000, fdv: 200_000, liquidityUsd: 50_000,
    volume: { m5: 2_000, h1: 30_000, h6: 100_000, h24: 300_000 },
    buys1h: 500, sells1h: 400, buys24h: 5_000, sells24h: 4_000, priceChange1h: 20, priceChange24h: 150,
    pairCreatedAt: Date.now() - 5 * 3_600_000, activeBoosts: 0, socials: [], websites: [], ...over,
  };
}

export function jup(over: Partial<JupToken> = {}): JupToken {
  return {
    id: MINT, name: 'Test', symbol: 'TST', decimals: 6, holderCount: 1500, mcap: 200_000, liquidity: 50_000,
    firstPool: { id: POOL, createdAt: new Date(Date.now() - 5 * 3_600_000).toISOString() },
    stats1h: { buyVolume: 15_000, sellVolume: 15_000, buyOrganicVolume: 6_000, sellOrganicVolume: 4_000, numBuys: 500, numSells: 400, numTraders: 300, numOrganicBuyers: 40, numNetBuyers: 60, holderChange: 5, liquidityChange: 2 },
    audit: { mintAuthorityDisabled: true, freezeAuthorityDisabled: true }, organicScore: 70, ...over,
  };
}
