import { describe, it, expect } from 'vitest';
import { evaluateSecurity, parseExtensions } from '../src/engines/security.js';
import { rug, market, jup, MINT } from './fixtures.js';

describe('security engine', () => {
  it('PASSes a clean token and excludes the liquidity pool from holder concentration', () => {
    const r = evaluateSecurity({ mint: MINT, rug: rug(), jup: jup(), market: market() });
    expect(r.critical).toEqual([]);
    expect(r.classification).toBe('PASS');
    expect(r.top10Pct).toBeCloseTo(15, 5); // 10 x 1.5%, pool's 7.7% excluded
    expect(r.holders.find((h) => h.owner.startsWith('Gu'))).toBeUndefined();
  });

  it('regression: inactive Token-2022 extension keys (null/false) are NOT flagged', () => {
    expect(parseExtensions(rug().token_extensions)).toEqual([]);
  });

  it('flags live dangerous extensions', () => {
    const ex = parseExtensions({ permanentDelegate: { delegate: 'Del1111111111111111111111111111111111111111' }, nonTransferable: true, transferHook: { programId: 'Hook111111111111111111111111111111111111111' } });
    expect(ex.map((e) => e.name).sort()).toEqual(['nonTransferable', 'permanentDelegate', 'transferHook']);
    const r = evaluateSecurity({ mint: MINT, rug: rug({ token_extensions: { permanentDelegate: { delegate: 'Del1111111111111111111111111111111111111111' } } }), jup: jup(), market: market() });
    expect(r.classification).toBe('REJECT');
  });

  it('REJECTs enabled mint authority / freeze authority', () => {
    expect(evaluateSecurity({ mint: MINT, rug: rug({ mintAuthority: 'Auth111111111111111111111111111111111111111' }), jup: jup(), market: market() }).classification).toBe('REJECT');
    expect(evaluateSecurity({ mint: MINT, rug: rug({ freezeAuthority: 'Auth111111111111111111111111111111111111111' }), jup: jup(), market: market() }).classification).toBe('REJECT');
  });

  it('REJECTs creators with rug history', () => {
    const r = evaluateSecurity({ mint: MINT, rug: rug({ risks: [{ name: 'Creator history of rugged tokens', value: '', description: '', score: 91200, level: 'danger' }] }), jup: jup(), market: market() });
    expect(r.classification).toBe('REJECT');
    expect(r.critical.join()).toMatch(/history of rugged/);
  });

  it('never PASSes when RugCheck is unavailable (UNKNOWN != PASS)', () => {
    const r = evaluateSecurity({ mint: MINT, rug: null, jup: jup(), market: market() });
    expect(r.classification).toBe('WARNING');
    expect(r.unknowns.length).toBeGreaterThan(0);
    expect(r.mintAuthority).toBe('revoked'); // from Jupiter audit
  });

  it('never PASSes when nothing is known', () => {
    const r = evaluateSecurity({ mint: MINT, rug: null, jup: null, market: null });
    expect(r.classification).toBe('WARNING');
    expect(r.mintAuthority).toBe('UNKNOWN');
  });

  it('REJECTs single-wallet dominance and honeypot patterns', () => {
    const whales = rug({ topHolders: [{ address: 'a', owner: 'Whale', pct: 55, uiAmount: 1, insider: false }] });
    expect(evaluateSecurity({ mint: MINT, rug: whales, jup: jup(), market: market() }).classification).toBe('REJECT');
    expect(evaluateSecurity({ mint: MINT, rug: rug(), jup: jup(), market: market({ buys24h: 300, sells24h: 0 }) }).classification).toBe('REJECT');
  });

  it('detects liquidity pulls and developer selling vs previous snapshot', () => {
    const r = evaluateSecurity({ mint: MINT, rug: rug(), jup: jup(), market: market({ liquidityUsd: 20_000 }), prev: { liquidityUsd: 50_000, devPct: 5, top10Pct: 15 } });
    expect(r.classification).toBe('REJECT');
    expect(r.critical.join()).toMatch(/Liquidity fell 60%/);
    expect(r.warnings.join()).toMatch(/Developer reduced holdings/);
  });

  it('warns on bot-dominated volume', () => {
    const r = evaluateSecurity({ mint: MINT, rug: rug(), jup: jup({ stats1h: { buyVolume: 50_000, sellVolume: 50_000, buyOrganicVolume: 500, sellOrganicVolume: 500, numBuys: 100, numSells: 100, numTraders: 80 } }), market: market() });
    expect(r.warnings.join()).toMatch(/organic/);
    expect(r.classification).toBe('WARNING');
  });

  it('flags large linked-wallet clusters', () => {
    const r = evaluateSecurity({ mint: MINT, rug: rug({ insiderNetworks: [{ id: 'x', size: 20, type: 'transfer', tokenAmount: 400_000_000_000_000, activeAccounts: 20 }] }), jup: jup(), market: market() });
    expect(r.classification).toBe('REJECT');
  });
});

describe('sell test (Jupiter quote honeypot check)', () => {
  const st = (o: Partial<import('../src/engines/sellTest.js').SellTest>) =>
    ({ status: 'ok', testSol: 0.1, roundTripLossPct: 3, buyImpactPct: 1, sellImpactPct: 1, venue: 'Pump.fun', ...o }) as import('../src/engines/sellTest.js').SellTest;
  const base = () => ({ mint: MINT, rug: rug(), jup: jup(), market: market() });

  it('buy route without sell route is REJECT', () => {
    const r = evaluateSecurity({ ...base(), sellTest: st({ status: 'no_sell_route', roundTripLossPct: null }) });
    expect(r.classification).toBe('REJECT');
  });
  it('round trip losing 40%+ is REJECT', () => {
    expect(evaluateSecurity({ ...base(), sellTest: st({ roundTripLossPct: 55 }) }).classification).toBe('REJECT');
  });
  it('a sell test that could not run is never PASS', () => {
    const r = evaluateSecurity({ ...base(), sellTest: null });
    expect(r.classification).not.toBe('PASS');
    expect(r.checks.sellTest).toBe('unknown');
  });
  it('a normal round trip keeps the check ok', () => {
    const r = evaluateSecurity({ ...base(), sellTest: st({ roundTripLossPct: 4 }) });
    expect(r.checks.sellTest).toBe('ok');
    expect(r.critical.some((c) => c.includes('Sell test'))).toBe(false);
  });
});
