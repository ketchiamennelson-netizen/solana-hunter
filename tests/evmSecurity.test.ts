import { describe, it, expect } from 'vitest';
import { evaluateEvmSecurity, type EvmSecurityInput } from '../src/engines/evmSecurity.js';
import type { GoPlusToken } from '../src/providers/evm.js';

const POOL = '0x6f52c0e0cad6dd750ee42e094c088f827f45d11d';
const clean: GoPlusToken = {
  is_open_source: '1', is_proxy: '0', is_mintable: '0', owner_address: '0x0000000000000000000000000000000000000000',
  can_take_back_ownership: '0', owner_change_balance: '0', hidden_owner: '0', selfdestruct: '0', external_call: '0',
  buy_tax: '0.01', sell_tax: '0.01', cannot_buy: '0', cannot_sell_all: '0', slippage_modifiable: '0', personal_slippage_modifiable: '0',
  is_honeypot: '0', transfer_pausable: '0', is_blacklisted: '0', trading_cooldown: '0', anti_whale_modifiable: '0',
  honeypot_with_same_creator: '0', holder_count: '900', creator_percent: '0.01',
  holders: [
    { address: POOL, tag: 'PancakeV2', is_contract: 1, percent: '0.30', is_locked: 0 },
    { address: '0x000000000000000000000000000000000000dead', is_contract: 0, percent: '0.05', is_locked: 1 },
    { address: '0x1111111111111111111111111111111111111111', is_contract: 0, percent: '0.03', is_locked: 0 },
    { address: '0x2222222222222222222222222222222222222222', is_contract: 0, percent: '0.02', is_locked: 0 },
  ],
  lp_holders: [{ address: '0x000000000000000000000000000000000000dead', is_contract: 0, percent: '0.99', is_locked: 1 }],
};
const base = (g: GoPlusToken | null, extra: Partial<EvmSecurityInput> = {}): EvmSecurityInput => ({
  goplus: g, honeypot: null, liquidityUsd: 20_000, buys24h: 300, sells24h: 200, vol1h: 10_000, poolAddresses: [POOL], ...extra,
});

describe('EVM security gate (Base / BNB Chain)', () => {
  it('passes only when every check returned data and found nothing', () => {
    const r = evaluateEvmSecurity(base(clean));
    expect(r.result.classification).toBe('PASS');
    expect(r.result.top10Pct).toBeCloseTo(5);   // pool and burn address excluded
    expect(r.extra.sellSim).toBe('ok');
    expect(r.extra.owner).toBe('renounced');
  });
  it('treats missing GoPlus data as UNKNOWN, never PASS', () => {
    const r = evaluateEvmSecurity(base(null));
    expect(r.result.classification).toBe('WARNING');
    expect(r.extra.sellSim).toBe('unknown');
  });
  it('an empty sell tax (no simulation yet) is UNKNOWN, not PASS', () => {
    const r = evaluateEvmSecurity(base({ ...clean, sell_tax: '', buy_tax: '' }));
    expect(r.result.classification).toBe('WARNING');
    expect(r.result.unknowns.join(' ')).toMatch(/Sell simulation/);
  });
  it('rejects honeypots from either source', () => {
    expect(evaluateEvmSecurity(base({ ...clean, is_honeypot: '1' })).result.classification).toBe('REJECT');
    expect(evaluateEvmSecurity(base(clean, { honeypot: { honeypotResult: { isHoneypot: true } } })).result.classification).toBe('REJECT');
    expect(evaluateEvmSecurity(base({ ...clean, cannot_sell_all: '1' })).result.classification).toBe('REJECT');
  });
  it('rejects high taxes and owner powers while the owner is active', () => {
    expect(evaluateEvmSecurity(base({ ...clean, sell_tax: '0.35' })).result.classification).toBe('REJECT');
    expect(evaluateEvmSecurity(base({ ...clean, sell_tax: '0.12' })).result.classification).toBe('WARNING');
    const owned = { ...clean, owner_address: '0x3333333333333333333333333333333333333333' };
    expect(evaluateEvmSecurity(base(owned)).result.classification).toBe('WARNING');
    expect(evaluateEvmSecurity(base({ ...owned, is_mintable: '1' })).result.classification).toBe('REJECT');
    expect(evaluateEvmSecurity(base({ ...owned, slippage_modifiable: '1' })).result.classification).toBe('REJECT');
    expect(evaluateEvmSecurity(base({ ...clean, is_mintable: '1' })).result.classification).toBe('WARNING');
  });
  it('rejects unverified contracts and unlocked LP held by one wallet', () => {
    expect(evaluateEvmSecurity(base({ ...clean, is_open_source: '0' })).result.classification).toBe('REJECT');
    const lp = { ...clean, lp_holders: [{ address: '0x4444444444444444444444444444444444444444', is_contract: 0, percent: '0.95', is_locked: 0 }] };
    expect(evaluateEvmSecurity(base(lp)).result.classification).toBe('REJECT');
  });
  it('partial GoPlus data is UNKNOWN, never a renounced owner', () => {
    const r = evaluateEvmSecurity(base({ buy_tax: '0', sell_tax: '0', holder_count: '66', holders: clean.holders }));
    expect(r.extra.owner).toBe('UNKNOWN');
    expect(r.result.classification).toBe('WARNING');
    expect(r.result.unknowns.join(' ')).toMatch(/partial data/);
  });
  it('excludes the v4 pool manager from holders', () => {
    const pm = '0x498581ff718922c3f8e6a244956af099b2652b2b';
    const v4 = { ...clean, dex: [{ name: 'UniswapV4', pool_manager: pm, pair: '0xabc' }], holders: [{ address: pm, is_contract: 1, percent: '0.70', is_locked: 0 }, ...clean.holders!] };
    expect(evaluateEvmSecurity(base(v4)).result.classification).toBe('PASS');
  });
  it('does not count a large unidentified contract holder as safe', () => {
    const curve = { ...clean, holders: [{ address: '0x5555555555555555555555555555555555555555', is_contract: 1, percent: '0.80', is_locked: 0 }, ...clean.holders!] };
    expect(evaluateEvmSecurity(base(curve)).result.classification).toBe('WARNING');
  });
});
