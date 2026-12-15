import { describe, it, expect } from 'vitest';
import { classifyStage, keywordsFor } from '../src/engines/narrative.js';
import { applyFilters } from '../src/engines/discovery.js';
import { classifyWallet } from '../src/engines/smartMoney.js';
import { DEFAULT_SETTINGS } from '../src/config/settings.js';

const base = { ageHours: 2, tokenCount: 2, tokenCountPrev: 0, volume24h: 100_000, volume24hPrev: null, leaderShare: 0.5, mentions: null, mentionsPrev: null, notableAuthors: null, outsideCrypto: null };

describe('narrative lifecycle', () => {
  it('classifies each stage', () => {
    expect(classifyStage(base)).toBe('BRAND_NEW');
    expect(classifyStage({ ...base, ageHours: 10, tokenCount: 3 })).toBe('EARLY_EMERGING');
    expect(classifyStage({ ...base, ageHours: 20, tokenCount: 5, tokenCountPrev: 3 })).toBe('GAINING_MOMENTUM');
    expect(classifyStage({ ...base, ageHours: 30, tokenCount: 3, outsideCrypto: true, notableAuthors: 8 })).toBe('MAINSTREAM_ATTENTION');
    expect(classifyStage({ ...base, ageHours: 30, tokenCount: 18 })).toBe('OVERCROWDED');
    expect(classifyStage({ ...base, ageHours: 40, tokenCount: 5, volume24h: 10_000, volume24hPrev: 100_000 })).toBe('LOSING_MOMENTUM');
  });
  it('extracts meaningful keywords', () => {
    expect(keywordsFor('Laura Sats the official coin')).toEqual(['laura', 'sats']);
  });
});

describe('discovery filters', () => {
  const ok = { ageMin: 120, mcap: 100_000, liquidity: 30_000, vol1h: 10_000, vol24h: 50_000, holderChange1h: 2, netBuyers1h: 10, liquidityChange1h: 1 };
  it('passes a token inside the window', () => expect(applyFilters(ok, DEFAULT_SETTINGS).pass).toBe(true));
  it('defers tokens younger than the minimum age', () => expect(applyFilters({ ...ok, ageMin: 2 }, DEFAULT_SETTINGS).hardFail).toMatch(/too young/));
  it('allows one soft-threshold exception', () => {
    const r = applyFilters({ ...ok, mcap: 200_000 }, DEFAULT_SETTINGS);
    expect(r.pass).toBe(true);
    expect(r.misses.length).toBe(1);
  });
  it('rejects tokens missing several thresholds', () => expect(applyFilters({ ...ok, mcap: 900_000, vol1h: 100, liquidity: 9_000 }, DEFAULT_SETTINGS).pass).toBe(false));
  it('hard-fails dust liquidity', () => expect(applyFilters({ ...ok, liquidity: 1_000 }, DEFAULT_SETTINGS).hardFail).toBeTruthy());
});

describe('wallet classification', () => {
  const w = { outcomes: 0, wins: 0, losses: 0, early: 0, insiderFlags: 0, devLinked: false };
  it('requires sufficient history before a strong label', () => {
    expect(classifyWallet({ ...w, outcomes: 3, wins: 3 })).toBe('UNCLASSIFIED');
    expect(classifyWallet({ ...w, outcomes: 10, wins: 5, losses: 5 })).toBe('VERIFIED_PERFORMER');
  });
  it('labels other classes', () => {
    expect(classifyWallet({ ...w, devLinked: true, outcomes: 20, wins: 20 })).toBe('DEVELOPER_LINKED');
    expect(classifyWallet({ ...w, insiderFlags: 3 })).toBe('POTENTIAL_INSIDER');
    expect(classifyWallet({ ...w, early: 6, wins: 2, outcomes: 6, losses: 4 })).toBe('EARLY_ENTRY_SPECIALIST');
    expect(classifyWallet({ ...w, outcomes: 6, losses: 5 })).toBe('HIGH_RISK_SPECULATOR');
  });
});
