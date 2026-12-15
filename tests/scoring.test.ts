import { describe, it, expect } from 'vitest';
import { scoreToken, classify, type ScoreFeatures } from '../src/engines/scoring.js';
import { evaluateSecurity } from '../src/engines/security.js';
import { computeUpside } from '../src/engines/upside.js';
import { rug, market, jup, MINT } from './fixtures.js';

function features(over: Partial<ScoreFeatures> = {}): ScoreFeatures {
  const security = evaluateSecurity({ mint: MINT, rug: rug(), jup: jup(), market: market() });
  return {
    ageHours: 5, marketCap: 200_000, liquidityUsd: 50_000, liquidityChange1hPct: 2, vol1h: 30_000, vol24h: 300_000,
    buys1h: 500, sells1h: 400, priceChange5m: 2, priceChange1h: 20, priceChange24h: 150, holderCount: 1500, holderChange1hPct: 5,
    organicBuyers1h: 40, netBuyers1h: 60, organicVolumeRatio1h: 0.33, organicScore: 70, paidPromotion: false, security,
    narrative: { name: 'TEST', stage: 'EARLY_EMERGING', catalystVerified: true, hasCatalyst: true, tokenRank: 1, tokenCount: 3, socialGrowthPct: 80, leaderShare: 0.5 },
    social: { mentions: 100, uniqueAuthors: 60, notableAuthors: 5, botSuspectRatio: 0.1 },
    smartMoney: { verifiedWallets: 2, earlyWallets: 1, independentClusters: 3, accumulating: true, devLinkedWallets: 0 },
    developer: { riskLevel: 'low', tokensLaunched: 1 },
    upside: computeUpside({ marketCap: 200_000, fdv: 200_000, priceUsd: 0.0002, liquidityUsd: 50_000, feePct: 1 }),
    ...over,
  };
}

describe('scoring engine', () => {
  it('total is the sum of components and within 0-100', () => {
    const r = scoreToken(features());
    const sum = Object.values(r.components).reduce((s, c) => s + c.score, 0);
    expect(r.total).toBeCloseTo(sum, 5);
    expect(r.total).toBeLessThanOrEqual(100);
    for (const c of Object.values(r.components)) expect(c.score).toBeLessThanOrEqual(c.max);
  });

  it('a strong, fully-evidenced token scores high with HIGH confidence', () => {
    const r = scoreToken(features());
    expect(r.total).toBeGreaterThanOrEqual(80);
    expect(r.confidence).toBe('HIGH');
    expect(r.verdict).toBe('POSSIBLE EARLY ENTRY');
  });

  it('security REJECT overrides any numerical score', () => {
    const security = evaluateSecurity({ mint: MINT, rug: rug({ mintAuthority: 'Auth111111111111111111111111111111111111111' }), jup: jup(), market: market() });
    const r = scoreToken(features({ security }));
    expect(r.securityOverride).toBe(true);
    expect(r.verdict).toBe('AVOID');
    expect(r.classification).toMatch(/REJECT/);
  });

  it('an exciting narrative alone does not produce a high score', () => {
    const r = scoreToken(features({ holderCount: 80, organicBuyers1h: 2, netBuyers1h: 0, holderChange1hPct: -10, smartMoney: null, social: null,
      liquidityUsd: 9_000, security: evaluateSecurity({ mint: MINT, rug: null, jup: jup(), market: market() }) }));
    expect(r.total).toBeLessThan(70);
    expect(r.verdict).toBe('AVOID');
  });

  it('missing evidence lowers confidence', () => {
    const r = scoreToken(features({ social: null, smartMoney: null, narrative: null, organicBuyers1h: null }));
    expect(r.confidence).toBe('LOW');
  });

  it('every component explains itself', () => {
    const r = scoreToken(features());
    for (const c of Object.values(r.components)) expect(c.reasons.length).toBeGreaterThan(0);
  });

  it('classification bands match the spec', () => {
    expect(classify(95)).toBe('EXCEPTIONAL RESEARCH CANDIDATE');
    expect(classify(85)).toBe('HIGH-POTENTIAL WATCHLIST');
    expect(classify(75)).toBe('MONITOR FOR CONFIRMATION');
    expect(classify(65)).toBe('WEAK OPPORTUNITY');
    expect(classify(40)).toBe('REJECT');
  });
});

describe('spec v2 score shape', () => {
  it('uses the v2 weights and gives security no points', async () => {
    const { WEIGHTS } = await import('../src/engines/scoring.js');
    expect(Object.values(WEIGHTS).reduce((a, b) => a + b, 0)).toBe(100);
    const r = scoreToken(features());
    expect(Object.keys(r.components)).not.toContain('security');
    expect(r.components.onChain.max).toBe(20);
    expect(r.components.smartMoney.max).toBe(20);
  });
  it('a vertical pump is never an early entry (anti-FOMO)', () => {
    const r = scoreToken(features({ priceChange1h: 250 }));
    expect(r.antiFomo).not.toBeNull();
    expect(r.verdict).not.toBe('POSSIBLE EARLY ENTRY');
  });
  it('a WARNING security gate is never an early entry', () => {
    const security = evaluateSecurity({ mint: MINT, rug: null, jup: jup(), market: market() });
    expect(security.classification).toBe('WARNING');
    expect(scoreToken(features({ security })).verdict).not.toBe('POSSIBLE EARLY ENTRY');
  });
});
