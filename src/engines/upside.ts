/**
 * Market-cap scenario & executable-return calculator.
 *
 * Model: the token trades mainly in a constant-product AMM pool whose USD liquidity is split
 * ~50/50 between token and quote (SOL/USDC). For a single CPAMM pool, a price multiple m requires
 * the quote reserve to grow by sqrt(m), so net buy inflow ≈ Q·(√m − 1) where Q = liquidity/2.
 * Entry/exit slippage for a position of size x against quote reserve Q is ≈ x / (Q + x).
 *
 * This is a simplification (multi-pool routing, LP adds/removals and sell pressure all change the
 * picture). Results are ESTIMATES and are labelled as such.
 */
export interface UpsideInput {
  marketCap: number | null;
  fdv: number | null;
  priceUsd: number | null;
  liquidityUsd: number | null;
  feePct: number;                 // per-side cost (pool fee + priority/platform), percent
  positions?: number[];           // USD
  historical?: { n: number; p10: number; p50: number; p90: number } | null; // observed 7d multiples for similar tokens
}

export interface ScenarioRow {
  multiple: number;
  targetMarketCap: number;
  requiredNetInflowUsd: number | null;
  positions: { invest: number; theoreticalValue: number; executableValue: number; executableReturnPct: number; exitImpactPct: number }[];
}

export interface CaseRow { name: 'BEAR' | 'BASE' | 'BULL'; multiple: number; basis: string; positions: ScenarioRow['positions'] }

export interface UpsideResult {
  available: boolean;
  reason?: string;
  quoteReserveUsd: number | null;
  entrySlippagePct: Record<number, number>;
  scenarios: ScenarioRow[];
  cases: CaseRow[];
  notes: string[];
}

export const MULTIPLES = [2, 5, 10, 50, 100];

export function computeUpside(inp: UpsideInput): UpsideResult {
  const positions = inp.positions ?? [20, 50, 100];
  const notes: string[] = [];
  if (!inp.marketCap || !inp.liquidityUsd || inp.liquidityUsd <= 0) {
    return { available: false, reason: 'market cap or liquidity unknown', quoteReserveUsd: null, entrySlippagePct: {}, scenarios: [], cases: [], notes };
  }
  const fee = inp.feePct / 100;
  const Q = inp.liquidityUsd / 2;
  const entrySlippagePct: Record<number, number> = {};

  const evaluate = (m: number) => positions.map((x) => {
    const net = x * (1 - fee);
    const slipIn = net / (Q + net);
    entrySlippagePct[x] = slipIn * 100;
    const tokensValueAtEntry = net * (1 - slipIn);        // spot value of tokens received
    const theoreticalValue = tokensValueAtEntry * m;        // spot value after price multiple m
    const Qm = Q * Math.sqrt(Math.max(m, 0));               // quote reserve after move (single-pool CPAMM)
    const received = Qm > 0 ? (theoreticalValue * Qm) / (Qm + theoreticalValue) : 0;
    const executableValue = received * (1 - fee);
    const exitImpactPct = theoreticalValue > 0 ? (1 - received / theoreticalValue) * 100 : 100;
    return {
      invest: x,
      theoreticalValue: round2(x * m),
      executableValue: round2(executableValue),
      executableReturnPct: round2((executableValue / x - 1) * 100),
      exitImpactPct: round2(exitImpactPct),
    };
  });

  const scenarios: ScenarioRow[] = MULTIPLES.map((m) => ({
    multiple: m,
    targetMarketCap: inp.marketCap! * m,
    requiredNetInflowUsd: Math.round(Q * (Math.sqrt(m) - 1)),
    positions: evaluate(m),
  }));

  let cases: CaseRow[];
  if (inp.historical && inp.historical.n >= 20) {
    const h = inp.historical;
    const basis = `observed 7d outcomes of ${h.n} similar tracked tokens`;
    cases = [
      { name: 'BEAR', multiple: h.p10, basis: `10th percentile of ${basis}`, positions: evaluate(h.p10) },
      { name: 'BASE', multiple: h.p50, basis: `median of ${basis}`, positions: evaluate(h.p50) },
      { name: 'BULL', multiple: h.p90, basis: `90th percentile of ${basis}`, positions: evaluate(h.p90) },
    ];
  } else {
    notes.push('Bear/base/bull multiples are ASSUMPTIONS (insufficient tracked history to calibrate).');
    cases = [
      { name: 'BEAR', multiple: 0.2, basis: 'assumption: narrative fails / liquidity deteriorates', positions: evaluate(0.2) },
      { name: 'BASE', multiple: 1.5, basis: 'assumption: moderate growth', positions: evaluate(1.5) },
      { name: 'BULL', multiple: 5, basis: 'assumption: narrative gains significant traction', positions: evaluate(5) },
    ];
  }

  if (inp.fdv && inp.marketCap && inp.fdv > inp.marketCap * 1.2) notes.push(`FDV (${Math.round(inp.fdv)}) exceeds market cap — unlocked supply may add sell pressure.`);
  const big = scenarios.find((s) => s.multiple === 100);
  if (big && big.targetMarketCap > 50_000_000) notes.push(`100X implies a ~${(big.targetMarketCap / 1e6).toFixed(0)}M USD market cap — achieved by a very small fraction of memecoins.`);
  notes.push('Executable values assume liquidity grows with price in a single pool; real exits can be worse if LP is removed or sellers crowd out.');
  return { available: true, quoteReserveUsd: Math.round(Q), entrySlippagePct, scenarios, cases, notes };
}

const round2 = (v: number) => Math.round(v * 100) / 100;
