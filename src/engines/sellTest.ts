import { jupiterQuote, SOL_MINT } from '../providers/jupiter.js';

/**
 * Honeypot test (spec v2 §3): ask Jupiter for a BUY quote of a small SOL amount, then a SELL quote for the tokens that buy
 * would return. Quotes only — nothing is traded. It proves a sell route exists and measures what a round trip would lose
 * to fees, taxes and price impact. It cannot see every trap (e.g. a freeze applied later), so it never means "safe".
 */
export interface SellTest {
  status: 'ok' | 'no_sell_route' | 'not_tradable' | 'unknown';
  testSol: number;
  roundTripLossPct: number | null;
  buyImpactPct: number | null;
  sellImpactPct: number | null;
  venue: string | null;
}

export const TEST_LAMPORTS = 100_000_000; // 0.1 SOL

export async function runSellTest(mint: string): Promise<SellTest> {
  const base: SellTest = { status: 'unknown', testSol: TEST_LAMPORTS / 1e9, roundTripLossPct: null, buyImpactPct: null, sellImpactPct: null, venue: null };
  let buy;
  try { buy = await jupiterQuote(SOL_MINT, mint, String(TEST_LAMPORTS)); } catch { return base; }
  if (!buy) return { ...base, status: 'not_tradable' };
  const venue = buy.routePlan?.[0]?.swapInfo?.label ?? null;
  const buyImpactPct = Number(buy.priceImpactPct) * 100;
  if (!(Number(buy.outAmount) > 0)) return { ...base, venue, buyImpactPct };
  let sell;
  try { sell = await jupiterQuote(mint, SOL_MINT, buy.outAmount); } catch { return { ...base, venue, buyImpactPct }; }
  if (!sell) {
    // Confirm with a 10x smaller sell before calling it unsellable (avoids a false alarm from one bad quote).
    let small;
    try { small = await jupiterQuote(mint, SOL_MINT, (BigInt(buy.outAmount) / 10n).toString()); } catch { return { ...base, venue, buyImpactPct }; }
    if (!small) return { ...base, status: 'no_sell_route', venue, buyImpactPct };
    return { ...base, status: 'ok', venue, buyImpactPct, sellImpactPct: Number(small.priceImpactPct) * 100,
      roundTripLossPct: Math.max(0, (1 - (Number(small.outAmount) * 10) / TEST_LAMPORTS) * 100) };
  }
  const back = Number(sell.outAmount);
  return {
    status: 'ok', testSol: base.testSol, venue, buyImpactPct,
    sellImpactPct: Number(sell.priceImpactPct) * 100,
    roundTripLossPct: Math.max(0, (1 - back / TEST_LAMPORTS) * 100),
  };
}
