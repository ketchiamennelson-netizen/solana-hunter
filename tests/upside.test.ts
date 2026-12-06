import { describe, it, expect } from 'vitest';
import { computeUpside } from '../src/engines/upside.js';
import { executableReturn } from '../src/engines/performance.js';

describe('upside calculator', () => {
  const u = computeUpside({ marketCap: 100_000, fdv: 100_000, priceUsd: 0.0001, liquidityUsd: 20_000, feePct: 1 });
  it('computes all five multiples with required inflow from CPAMM math', () => {
    expect(u.scenarios.map((s) => s.multiple)).toEqual([2, 5, 10, 50, 100]);
    const x2 = u.scenarios[0];
    expect(x2.targetMarketCap).toBe(200_000);
    expect(x2.requiredNetInflowUsd).toBe(Math.round(10_000 * (Math.SQRT2 - 1)));
  });
  it('executable value is always below theoretical value (fees, slippage, exit impact)', () => {
    for (const s of u.scenarios) for (const p of s.positions) expect(p.executableValue).toBeLessThan(p.theoreticalValue);
  });
  it('larger positions suffer more slippage', () => {
    expect(u.entrySlippagePct[100]).toBeGreaterThan(u.entrySlippagePct[20]);
  });
  it('labels default bear/base/bull as assumptions without history, and calibrates with history', () => {
    expect(u.notes.join()).toMatch(/ASSUMPTIONS/);
    const h = computeUpside({ marketCap: 100_000, fdv: 100_000, priceUsd: 1, liquidityUsd: 20_000, feePct: 1, historical: { n: 40, p10: 0.05, p50: 0.7, p90: 4 } });
    expect(h.cases.map((c) => c.multiple)).toEqual([0.05, 0.7, 4]);
  });
  it('is unavailable without liquidity instead of inventing numbers', () => {
    expect(computeUpside({ marketCap: 100_000, fdv: null, priceUsd: null, liquidityUsd: null, feePct: 1 }).available).toBe(false);
  });
  it('executable return penalises thin exit liquidity', () => {
    const deep = executableReturn(50_000, 100_000, 2)!;
    const thin = executableReturn(50_000, 500, 2)!;
    expect(deep).toBeGreaterThan(thin);
    expect(deep).toBeLessThan(100);
  });
});
