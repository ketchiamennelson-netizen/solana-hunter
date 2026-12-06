import { registerProvider, requestJson } from '../lib/http.js';

registerProvider('rugcheck', { rps: 1, burst: 2 });
const BASE = 'https://api.rugcheck.xyz/v1';

export interface RcRisk { name: string; value: string; description: string; score: number; level: 'danger' | 'warn' | 'info' | string }
export interface RcHolder { address: string; owner: string; pct: number; uiAmount: number; insider: boolean }
export interface RcMarket {
  pubkey: string; marketType: string; mintA: string; mintB: string;
  lp?: { lpLockedPct?: number; lpLockedUSD?: number; quoteUSD?: number; baseUSD?: number; quoteMint?: string };
}
export interface RcReport {
  mint: string; tokenProgram: string; creator?: string; creatorBalance?: number;
  token?: { supply: number; decimals: number; mintAuthority: string | null; freezeAuthority: string | null };
  token_extensions?: unknown; tokenMeta?: { name?: string; symbol?: string; mutable?: boolean; updateAuthority?: string };
  topHolders?: RcHolder[]; freezeAuthority: string | null; mintAuthority: string | null;
  risks?: RcRisk[]; score?: number; score_normalised?: number;
  markets?: RcMarket[]; totalMarketLiquidity?: number; totalHolders?: number; rugged?: boolean;
  transferFee?: { pct: number; maxAmount: number; authority: string };
  graphInsidersDetected?: number;
  insiderNetworks?: { id: string; size: number; type: string; tokenAmount: number; activeAccounts: number }[] | null;
  creatorTokens?: { mint: string; marketCap?: number; createdAt?: string }[] | null;
  launchpad?: { name?: string; platform?: string } | null;
}

export const rugcheck = {
  report: (mint: string) => requestJson<RcReport>('rugcheck', `${BASE}/tokens/${mint}/report`, { okStatuses: [400, 404], timeoutMs: 30_000 }),
};
