/**
 * Danger signs learned from this system's own logged results (27 Dec: 4,266 coins over 11 days; see scripts/learn.py).
 *
 * Solana cut-offs were taken from the older half of the coins and checked on the newer half. With all 4 signs about 80%
 * were dead within a day in BOTH halves; with 3 or more the typical coin lost almost everything. 0-1 signs is not a good
 * sign: those coins still lost money on average. So this is only ever used to hold coins back, never to add points.
 * Base/BNB: 99% of coins whose liquidity was 87%+ of market cap died, against 83% of the rest.
 */
export interface DangerResult { signs: string[]; unknown: string[]; checked: number; high: boolean }

export const DANGER = { ageHours: 0.46, liqMcap: 0.58, top10Pct: 19.1, organicRatio: 0.0032, highAt: 3, evmLiqMcap: 0.87 };

export function dangerSigns(f: { chain?: 'solana' | 'base' | 'bsc'; ageHours: number | null; marketCap: number | null; liquidityUsd: number | null;
  organicVolumeRatio1h: number | null; top10Pct: number | null }): DangerResult {
  const signs: string[] = [], unknown: string[] = [];
  const lm = f.liquidityUsd !== null && f.marketCap ? f.liquidityUsd / f.marketCap : null;
  const test = (v: number | null, hit: (x: number) => boolean, sign: (x: number) => string, name: string) => {
    if (v === null) unknown.push(name); else if (hit(v)) signs.push(sign(v));
  };
  if ((f.chain ?? 'solana') !== 'solana') {
    test(lm, (x) => x >= DANGER.evmLiqMcap, (x) => `liquidity is ${(x * 100).toFixed(0)}% of market cap`, 'liquidity vs market cap');
    return { signs, unknown, checked: 1, high: signs.length > 0 };
  }
  test(f.ageHours, (x) => x < DANGER.ageHours, (x) => `only ${Math.round(x * 60)} minutes old`, 'age');
  test(lm, (x) => x >= DANGER.liqMcap, (x) => `liquidity is ${(x * 100).toFixed(0)}% of market cap`, 'liquidity vs market cap');
  test(f.top10Pct, (x) => x < DANGER.top10Pct, (x) => `holders look unusually spread out for a new coin (top 10 hold ${x.toFixed(0)}%), often one owner using many wallets`, 'holder spread');
  test(f.organicVolumeRatio1h, (x) => x < DANGER.organicRatio, (x) => `almost no real buyers in the volume (${(x * 100).toFixed(1)}% organic)`, 'organic volume');
  return { signs, unknown, checked: 4, high: signs.length >= DANGER.highAt };
}

/** One report line; the alert filter (scripts/hourly-check.sh) looks for "DANGER SIGNS: ⛔". */
export function dangerLine(d: DangerResult): string {
  const u = d.unknown.length ? ` · ❔ not checkable: ${d.unknown.join(', ')}` : '';
  return `DANGER SIGNS: ${d.high ? '⛔' : d.signs.length ? '⚠️' : d.unknown.length ? '❔' : '•'} ${d.signs.length} of ${d.checked}${d.signs.length ? ` — ${d.signs.join('; ')}` : ''}${u}`;
}
