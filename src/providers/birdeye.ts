import { registerProvider, requestJson } from '../lib/http.js';
import { env, capabilities } from '../config/env.js';

registerProvider('birdeye', { rps: 1, burst: 1 });

/** Optional enrichment. Returns null when not configured (caller marks data UNAVAILABLE). */
export const birdeye = {
  async overview(mint: string): Promise<Record<string, any> | null> {
    if (!capabilities.birdeye) return null;
    const r = await requestJson<{ success: boolean; data: Record<string, any> }>(
      'birdeye', `https://public-api.birdeye.so/defi/token_overview?address=${mint}`,
      { headers: { 'X-API-KEY': env.BIRDEYE_API_KEY!, 'x-chain': 'solana' }, okStatuses: [400, 404] },
    );
    return r?.success ? r.data : null;
  },
};
