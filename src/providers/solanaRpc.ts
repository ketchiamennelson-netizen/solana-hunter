import { registerProvider, requestJson } from '../lib/http.js';
import { rpcUrl, capabilities } from '../config/env.js';

registerProvider('solana_rpc', { rps: capabilities.helius ? 8 : 1, burst: capabilities.helius ? 10 : 2 });
registerProvider('helius_api', { rps: 2, burst: 3 });

async function rpc<T>(method: string, params: unknown[]): Promise<T | null> {
  const r = await requestJson<{ result?: T; error?: { message: string } }>('solana_rpc', rpcUrl, {
    method: 'POST', body: { jsonrpc: '2.0', id: 1, method, params },
  });
  if (r?.error) throw new Error(`rpc ${method}: ${r.error.message}`);
  return r?.result ?? null;
}

export const solanaRpc = {
  largestAccounts: (mint: string) =>
    rpc<{ value: { address: string; uiAmount: number }[] }>('getTokenLargestAccounts', [mint]),
  signatures: (address: string, limit = 1000, before?: string) =>
    rpc<{ signature: string; blockTime: number | null; err: unknown }[]>('getSignaturesForAddress', [address, { limit, ...(before ? { before } : {}) }]),
  transaction: (sig: string) =>
    rpc<any>('getTransaction', [sig, { maxSupportedTransactionVersion: 0, encoding: 'jsonParsed' }]),
  /**
   * Find who first funded a wallet: walk back to the oldest signature and read SOL transfers into the wallet.
   * Bounded to a few pages to keep cost predictable; returns null (UNKNOWN) if history is too deep.
   */
  async firstFunder(address: string, maxPages = 3): Promise<{ funder: string; lamports: number; at: number | null } | null> {
    let before: string | undefined;
    let oldest: { signature: string; blockTime: number | null } | undefined;
    for (let page = 0; page < maxPages; page++) {
      const sigs = await solanaRpc.signatures(address, 1000, before);
      if (!sigs || !sigs.length) break;
      oldest = sigs[sigs.length - 1];
      if (sigs.length < 1000) break;
      before = oldest.signature;
      if (page === maxPages - 1) return null; // history deeper than our bound: unknown
    }
    if (!oldest) return null;
    const tx = await solanaRpc.transaction(oldest.signature);
    const ixs: any[] = tx?.transaction?.message?.instructions ?? [];
    for (const ix of ixs) {
      const info = ix?.parsed?.info;
      if (ix?.program === 'system' && ix?.parsed?.type === 'transfer' && info?.destination === address) {
        return { funder: info.source, lamports: Number(info.lamports), at: tx.blockTime ?? null };
      }
    }
    return null;
  },
  /** Helius enhanced transactions (swaps) for a wallet. Requires HELIUS_API_KEY. */
  async heliusSwaps(address: string, limit = 100): Promise<any[] | null> {
    if (!capabilities.helius) return null;
    const key = process.env.HELIUS_API_KEY;
    return requestJson<any[]>('helius_api', `https://api.helius.xyz/v0/addresses/${address}/transactions?api-key=${key}&type=SWAP&limit=${limit}`);
  },
};
