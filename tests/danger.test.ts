import { describe, it, expect } from 'vitest';
import { dangerSigns, dangerLine } from '../src/engines/danger.js';

const clean = { ageHours: 3, marketCap: 100_000, liquidityUsd: 30_000, organicVolumeRatio1h: 0.05, top10Pct: 25 };
describe('danger signs', () => {
  it('none on a clean coin', () => { const d = dangerSigns(clean); expect(d.signs).toHaveLength(0); expect(d.high).toBe(false); });
  it('high at three signs', () => {
    expect(dangerSigns({ ...clean, ageHours: 0.2, top10Pct: 10 }).high).toBe(false);
    const d = dangerSigns({ ...clean, ageHours: 0.2, top10Pct: 10, organicVolumeRatio1h: 0.001 });
    expect(d.high).toBe(true);
    expect(dangerLine(d)).toContain('DANGER SIGNS: ⛔ 3 of 4');
  });
  it('missing data is reported as not checkable, never as clean', () => {
    const d = dangerSigns({ ageHours: null, marketCap: null, liquidityUsd: null, organicVolumeRatio1h: null, top10Pct: null });
    expect(d.unknown).toHaveLength(4);
    expect(dangerLine(d)).toContain('❔');
  });
  it('Base/BNB use only the liquidity rule', () => {
    expect(dangerSigns({ ...clean, chain: 'bsc', liquidityUsd: 90_000 }).high).toBe(true);
    expect(dangerSigns({ ...clean, chain: 'bsc', ageHours: 0.1, top10Pct: 5, organicVolumeRatio1h: null }).high).toBe(false);
  });
});
